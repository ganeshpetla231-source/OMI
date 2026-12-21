// OMI on-device language model engine: llama.cpp behind a small JNI surface used by OmiLlmPlugin.
// - Chat generation with the model's own chat template, streaming UTF-8-safe text pieces.
// - Prompt prefix reuse in the KV cache, so follow-up turns only evaluate the new tokens.
// - Optional GBNF grammar (JSON schema outputs, like Ollama's `format`).
// - Sentence embeddings from a separate embedding model (nomic-embed-text).
#include <jni.h>
#include <android/log.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include "llama.h"

#define TAG "OmiLlm"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

namespace {

struct Engine {
    llama_model *model = nullptr;
    llama_context *ctx = nullptr;
    const llama_vocab *vocab = nullptr;
    std::vector<llama_token> cached;  // tokens currently held in the KV cache (sequence 0)
    int n_ctx = 0;
    int n_batch = 0;
};

Engine g_chat;
Engine g_embed;
std::mutex g_chat_mutex;
std::mutex g_embed_mutex;
std::atomic<bool> g_abort{false};
bool g_backend_ready = false;

void ensure_backend() {
    if (!g_backend_ready) {
        llama_backend_init();
        g_backend_ready = true;
    }
}

void free_engine(Engine &engine) {
    if (engine.ctx) llama_free(engine.ctx);
    if (engine.model) llama_model_free(engine.model);
    engine = Engine{};
}

std::string to_string(JNIEnv *env, jstring value) {
    if (!value) return {};
    // GetStringUTFChars returns modified UTF-8 (wrong for emoji); use Java's real UTF-8 encoder.
    jclass string_class = env->FindClass("java/lang/String");
    jmethodID get_bytes = env->GetMethodID(string_class, "getBytes", "(Ljava/lang/String;)[B");
    jstring charset = env->NewStringUTF("UTF-8");
    auto bytes = (jbyteArray) env->CallObjectMethod(value, get_bytes, charset);
    jsize length = env->GetArrayLength(bytes);
    std::string result(static_cast<size_t>(length), '\0');
    env->GetByteArrayRegion(bytes, 0, length, reinterpret_cast<jbyte *>(result.data()));
    env->DeleteLocalRef(bytes);
    env->DeleteLocalRef(charset);
    env->DeleteLocalRef(string_class);
    return result;
}

jbyteArray to_bytes(JNIEnv *env, const std::string &value) {
    jbyteArray array = env->NewByteArray(static_cast<jsize>(value.size()));
    env->SetByteArrayRegion(array, 0, static_cast<jsize>(value.size()), reinterpret_cast<const jbyte *>(value.data()));
    return array;
}

std::vector<llama_token> tokenize(const llama_vocab *vocab, const std::string &text, bool add_special) {
    int capacity = static_cast<int>(text.size()) + 16;
    std::vector<llama_token> tokens(static_cast<size_t>(capacity));
    int count = llama_tokenize(vocab, text.c_str(), static_cast<int32_t>(text.size()), tokens.data(), capacity, add_special, true);
    if (count < 0) {
        tokens.resize(static_cast<size_t>(-count));
        count = llama_tokenize(vocab, text.c_str(), static_cast<int32_t>(text.size()), tokens.data(), -count, add_special, true);
    }
    tokens.resize(static_cast<size_t>(std::max(0, count)));
    return tokens;
}

std::string piece(const llama_vocab *vocab, llama_token token) {
    char buffer[256];
    int length = llama_token_to_piece(vocab, token, buffer, sizeof(buffer), 0, false);
    if (length < 0) {
        std::string large(static_cast<size_t>(-length), '\0');
        llama_token_to_piece(vocab, token, large.data(), -length, 0, false);
        return large;
    }
    return std::string(buffer, static_cast<size_t>(length));
}

// Length of the longest prefix of `text` that ends on a complete UTF-8 character.
size_t complete_utf8_prefix(const std::string &text) {
    size_t end = text.size();
    size_t index = end;
    int continuation = 0;
    while (index > 0 && continuation < 4) {
        auto byte = static_cast<unsigned char>(text[index - 1]);
        if ((byte & 0xC0) == 0x80) {
            continuation++;
            index--;
            continue;
        }
        int expected = (byte & 0x80) == 0 ? 1 : (byte & 0xE0) == 0xC0 ? 2 : (byte & 0xF0) == 0xE0 ? 3 : (byte & 0xF8) == 0xF0 ? 4 : 1;
        if (continuation + 1 < expected) return index - 1;
        return end;
    }
    return end;
}

bool decode_tokens(Engine &engine, const std::vector<llama_token> &tokens, size_t start, bool logits_for_last) {
    llama_batch batch = llama_batch_init(engine.n_batch, 0, 1);
    bool ok = true;
    for (size_t offset = start; offset < tokens.size() && ok; offset += static_cast<size_t>(engine.n_batch)) {
        size_t end = std::min(tokens.size(), offset + static_cast<size_t>(engine.n_batch));
        batch.n_tokens = 0;
        for (size_t index = offset; index < end; index++) {
            int slot = batch.n_tokens++;
            batch.token[slot] = tokens[index];
            batch.pos[slot] = static_cast<llama_pos>(index);
            batch.n_seq_id[slot] = 1;
            batch.seq_id[slot][0] = 0;
            batch.logits[slot] = logits_for_last && index == tokens.size() - 1;
        }
        if (g_abort.load()) {
            ok = false;
            break;
        }
        if (llama_decode(engine.ctx, batch) != 0) {
            LOGE("llama_decode failed at offset %zu", offset);
            ok = false;
        }
    }
    llama_batch_free(batch);
    return ok;
}

}  // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_omi_interview_llm_LlamaNative_loadChat(JNIEnv *env, jclass, jstring path, jint n_ctx, jint n_threads) {
    std::lock_guard<std::mutex> lock(g_chat_mutex);
    ensure_backend();
    free_engine(g_chat);
    std::string model_path = to_string(env, path);
    llama_model_params model_params = llama_model_default_params();
    model_params.use_mmap = true;
    g_chat.model = llama_model_load_from_file(model_path.c_str(), model_params);
    if (!g_chat.model) {
        LOGE("Could not load chat model %s", model_path.c_str());
        return JNI_FALSE;
    }
    llama_context_params params = llama_context_default_params();
    params.n_ctx = static_cast<uint32_t>(n_ctx);
    params.n_batch = 512;
    params.n_ubatch = 512;
    params.n_threads = n_threads;
    params.n_threads_batch = n_threads;
    params.no_perf = true;
    g_chat.ctx = llama_init_from_model(g_chat.model, params);
    if (!g_chat.ctx) {
        free_engine(g_chat);
        LOGE("Could not create chat context");
        return JNI_FALSE;
    }
    g_chat.vocab = llama_model_get_vocab(g_chat.model);
    g_chat.n_ctx = static_cast<int>(llama_n_ctx(g_chat.ctx));
    g_chat.n_batch = 512;
    LOGI("Chat model ready: ctx=%d threads=%d", g_chat.n_ctx, n_threads);
    return JNI_TRUE;
}

JNIEXPORT jboolean JNICALL
Java_com_omi_interview_llm_LlamaNative_loadEmbed(JNIEnv *env, jclass, jstring path, jint n_threads) {
    std::lock_guard<std::mutex> lock(g_embed_mutex);
    ensure_backend();
    free_engine(g_embed);
    std::string model_path = to_string(env, path);
    llama_model_params model_params = llama_model_default_params();
    g_embed.model = llama_model_load_from_file(model_path.c_str(), model_params);
    if (!g_embed.model) {
        LOGE("Could not load embedding model %s", model_path.c_str());
        return JNI_FALSE;
    }
    llama_context_params params = llama_context_default_params();
    params.n_ctx = 2048;
    params.n_batch = 2048;
    params.n_ubatch = 2048;
    params.n_threads = n_threads;
    params.n_threads_batch = n_threads;
    params.embeddings = true;
    params.no_perf = true;
    g_embed.ctx = llama_init_from_model(g_embed.model, params);
    if (!g_embed.ctx) {
        free_engine(g_embed);
        LOGE("Could not create embedding context");
        return JNI_FALSE;
    }
    g_embed.vocab = llama_model_get_vocab(g_embed.model);
    g_embed.n_ctx = 2048;
    g_embed.n_batch = 2048;
    LOGI("Embedding model ready");
    return JNI_TRUE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_omi_interview_llm_LlamaNative_applyTemplate(JNIEnv *env, jclass, jobjectArray roles, jobjectArray contents) {
    std::lock_guard<std::mutex> lock(g_chat_mutex);
    if (!g_chat.model) return nullptr;
    jsize count = env->GetArrayLength(roles);
    std::vector<std::string> role_values;
    std::vector<std::string> content_values;
    role_values.reserve(static_cast<size_t>(count));
    content_values.reserve(static_cast<size_t>(count));
    for (jsize index = 0; index < count; index++) {
        auto role = (jstring) env->GetObjectArrayElement(roles, index);
        auto content = (jstring) env->GetObjectArrayElement(contents, index);
        role_values.push_back(to_string(env, role));
        content_values.push_back(to_string(env, content));
        env->DeleteLocalRef(role);
        env->DeleteLocalRef(content);
    }
    std::vector<llama_chat_message> messages;
    for (size_t index = 0; index < role_values.size(); index++) {
        messages.push_back({role_values[index].c_str(), content_values[index].c_str()});
    }
    const char *tmpl = llama_model_chat_template(g_chat.model, nullptr);
    size_t total = 0;
    for (const auto &content : content_values) total += content.size();
    std::vector<char> buffer(total * 2 + 4096);
    int length = llama_chat_apply_template(tmpl, messages.data(), messages.size(), true, buffer.data(), static_cast<int32_t>(buffer.size()));
    if (length > static_cast<int>(buffer.size())) {
        buffer.resize(static_cast<size_t>(length));
        length = llama_chat_apply_template(tmpl, messages.data(), messages.size(), true, buffer.data(), static_cast<int32_t>(buffer.size()));
    }
    if (length < 0) {
        // ChatML, the format of the bundled Qwen model, if the template is unknown.
        std::string prompt;
        for (size_t index = 0; index < role_values.size(); index++) {
            prompt += "<|im_start|>" + role_values[index] + "\n" + content_values[index] + "<|im_end|>\n";
        }
        prompt += "<|im_start|>assistant\n";
        return to_bytes(env, prompt);
    }
    return to_bytes(env, std::string(buffer.data(), static_cast<size_t>(length)));
}

JNIEXPORT jstring JNICALL
Java_com_omi_interview_llm_LlamaNative_generate(JNIEnv *env, jclass, jstring prompt_value, jstring grammar_value,
                                                jfloat temperature, jfloat top_p, jint top_k, jfloat repeat_penalty,
                                                jint max_tokens, jint seed, jobjectArray stops_value, jobject callback) {
    std::lock_guard<std::mutex> lock(g_chat_mutex);
    if (!g_chat.ctx) return env->NewStringUTF("{\"error\":\"The on-device model is not loaded.\"}");
    g_abort.store(false);

    std::string prompt = to_string(env, prompt_value);
    std::string grammar = to_string(env, grammar_value);
    std::vector<std::string> stops;
    if (stops_value) {
        for (jsize index = 0; index < env->GetArrayLength(stops_value); index++) {
            auto stop = (jstring) env->GetObjectArrayElement(stops_value, index);
            std::string text = to_string(env, stop);
            if (!text.empty()) stops.push_back(text);
            env->DeleteLocalRef(stop);
        }
    }
    size_t longest_stop = 0;
    for (const auto &stop : stops) longest_stop = std::max(longest_stop, stop.size());

    jclass callback_class = env->GetObjectClass(callback);
    jmethodID on_token = env->GetMethodID(callback_class, "onToken", "([B)Z");

    std::vector<llama_token> tokens = tokenize(g_chat.vocab, prompt, true);
    int budget = std::max(16, std::min(static_cast<int>(max_tokens), g_chat.n_ctx / 2));
    int limit = g_chat.n_ctx - budget - 4;
    if (static_cast<int>(tokens.size()) > limit) {
        // Keep the most recent part of an over-long prompt, as Ollama does.
        tokens.erase(tokens.begin(), tokens.end() - limit);
        g_chat.cached.clear();
    }
    int prompt_tokens = static_cast<int>(tokens.size());

    size_t common = 0;
    while (common < g_chat.cached.size() && common < tokens.size() && g_chat.cached[common] == tokens[common]) common++;
    if (common == tokens.size() && common > 0) common--;  // always evaluate at least one token for logits
    llama_memory_t memory = llama_get_memory(g_chat.ctx);
    if (!llama_memory_seq_rm(memory, 0, static_cast<llama_pos>(common), -1)) {
        llama_memory_clear(memory, true);
        common = 0;
    }
    g_chat.cached.assign(tokens.begin(), tokens.begin() + static_cast<long>(common));
    if (!decode_tokens(g_chat, tokens, common, true)) {
        g_chat.cached.clear();
        llama_memory_clear(memory, true);
        return env->NewStringUTF(g_abort.load() ? "{\"stopReason\":\"abort\",\"promptTokens\":0,\"completionTokens\":0}" : "{\"error\":\"The on-device model could not read the prompt.\"}");
    }
    g_chat.cached = tokens;

    llama_sampler_chain_params chain_params = llama_sampler_chain_default_params();
    llama_sampler *sampler = llama_sampler_chain_init(chain_params);
    if (!grammar.empty()) {
        llama_sampler *grammar_sampler = llama_sampler_init_grammar(g_chat.vocab, grammar.c_str(), "root");
        if (grammar_sampler) llama_sampler_chain_add(sampler, grammar_sampler);
        else LOGE("Grammar could not be parsed; generating without it");
    }
    if (repeat_penalty > 1.0f) llama_sampler_chain_add(sampler, llama_sampler_init_penalties(64, repeat_penalty, 0.0f, 0.0f));
    if (temperature <= 0.0f) {
        llama_sampler_chain_add(sampler, llama_sampler_init_greedy());
    } else {
        llama_sampler_chain_add(sampler, llama_sampler_init_top_k(top_k > 0 ? top_k : 40));
        llama_sampler_chain_add(sampler, llama_sampler_init_top_p(top_p > 0.0f ? top_p : 0.9f, 1));
        llama_sampler_chain_add(sampler, llama_sampler_init_temp(temperature));
        llama_sampler_chain_add(sampler, llama_sampler_init_dist(seed < 0 ? LLAMA_DEFAULT_SEED : static_cast<uint32_t>(seed)));
    }

    std::string pending;     // generated text not yet sent (incomplete UTF-8 or a possible stop prefix)
    std::string generated;   // all generated text, for stop detection
    const char *stop_reason = "length";
    int completion_tokens = 0;
    bool stopped = false;

    auto flush = [&](bool final_flush) {
        size_t sendable = complete_utf8_prefix(pending);
        if (!final_flush && longest_stop > 1) {
            size_t hold = longest_stop - 1;
            sendable = sendable > hold ? complete_utf8_prefix(pending.substr(0, sendable - hold)) : 0;
        }
        if (sendable == 0) return true;
        std::string out = pending.substr(0, sendable);
        pending.erase(0, sendable);
        jbyteArray bytes = to_bytes(env, out);
        jboolean keep_going = env->CallBooleanMethod(callback, on_token, bytes);
        env->DeleteLocalRef(bytes);
        return keep_going == JNI_TRUE;
    };

    llama_batch next = llama_batch_init(1, 0, 1);
    for (int step = 0; step < budget; step++) {
        if (g_abort.load()) {
            stop_reason = "abort";
            break;
        }
        llama_token token = llama_sampler_sample(sampler, g_chat.ctx, -1);
        if (llama_vocab_is_eog(g_chat.vocab, token)) {
            stop_reason = "stop";
            break;
        }
        completion_tokens++;
        std::string text = piece(g_chat.vocab, token);
        generated += text;
        pending += text;
        for (const auto &stop : stops) {
            size_t found = generated.find(stop, generated.size() > text.size() + stop.size() ? generated.size() - text.size() - stop.size() : 0);
            if (found != std::string::npos) {
                size_t cut = generated.size() - found;
                pending.erase(pending.size() > cut ? pending.size() - cut : 0);
                stop_reason = "stop";
                stopped = true;
                break;
            }
        }
        if (stopped) break;
        if (!flush(false)) {
            stop_reason = "abort";
            break;
        }
        next.n_tokens = 1;
        next.token[0] = token;
        next.pos[0] = static_cast<llama_pos>(g_chat.cached.size());
        next.n_seq_id[0] = 1;
        next.seq_id[0][0] = 0;
        next.logits[0] = true;
        if (llama_decode(g_chat.ctx, next) != 0) {
            stop_reason = "error";
            break;
        }
        g_chat.cached.push_back(token);
    }
    flush(true);
    llama_batch_free(next);
    llama_sampler_free(sampler);
    env->DeleteLocalRef(callback_class);

    std::string result = std::string("{\"stopReason\":\"") + stop_reason + "\",\"promptTokens\":" + std::to_string(prompt_tokens)
        + ",\"completionTokens\":" + std::to_string(completion_tokens) + "}";
    return env->NewStringUTF(result.c_str());
}

JNIEXPORT void JNICALL
Java_com_omi_interview_llm_LlamaNative_abort(JNIEnv *, jclass) {
    g_abort.store(true);
}

JNIEXPORT jfloatArray JNICALL
Java_com_omi_interview_llm_LlamaNative_embed(JNIEnv *env, jclass, jstring text_value) {
    std::lock_guard<std::mutex> lock(g_embed_mutex);
    if (!g_embed.ctx) return nullptr;
    std::string text = to_string(env, text_value);
    std::vector<llama_token> tokens = tokenize(g_embed.vocab, text, true);
    if (tokens.empty()) tokens.push_back(llama_vocab_bos(g_embed.vocab));
    if (static_cast<int>(tokens.size()) > g_embed.n_batch) tokens.resize(static_cast<size_t>(g_embed.n_batch));

    llama_memory_clear(llama_get_memory(g_embed.ctx), true);
    llama_batch batch = llama_batch_init(static_cast<int32_t>(tokens.size()), 0, 1);
    for (size_t index = 0; index < tokens.size(); index++) {
        batch.token[index] = tokens[index];
        batch.pos[index] = static_cast<llama_pos>(index);
        batch.n_seq_id[index] = 1;
        batch.seq_id[index][0] = 0;
        batch.logits[index] = true;
    }
    batch.n_tokens = static_cast<int32_t>(tokens.size());
    int status = llama_model_has_encoder(g_embed.model) && !llama_model_has_decoder(g_embed.model)
        ? llama_encode(g_embed.ctx, batch)
        : llama_decode(g_embed.ctx, batch);
    llama_batch_free(batch);
    if (status != 0) {
        LOGE("Embedding failed (%d)", status);
        return nullptr;
    }
    int n_embd = llama_model_n_embd(g_embed.model);
    const float *values = llama_get_embeddings_seq(g_embed.ctx, 0);
    if (!values) values = llama_get_embeddings_ith(g_embed.ctx, -1);
    if (!values) return nullptr;
    std::vector<float> vector(values, values + n_embd);
    double norm = 0.0;
    for (float value : vector) norm += static_cast<double>(value) * value;
    norm = std::sqrt(norm);
    if (norm > 0) for (float &value : vector) value = static_cast<float>(value / norm);
    jfloatArray result = env->NewFloatArray(n_embd);
    env->SetFloatArrayRegion(result, 0, n_embd, vector.data());
    return result;
}

JNIEXPORT void JNICALL
Java_com_omi_interview_llm_LlamaNative_unload(JNIEnv *, jclass) {
    std::lock_guard<std::mutex> chat_lock(g_chat_mutex);
    std::lock_guard<std::mutex> embed_lock(g_embed_mutex);
    free_engine(g_chat);
    free_engine(g_embed);
}

}  // extern "C"
