package com.omi.interview.llm;

import android.app.ActivityManager;
import android.content.Context;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Runs the language models bundled in the APK. Exposed to the web layer as "OmiLlm". */
@CapacitorPlugin(name = "OmiLlm")
public class OmiLlmPlugin extends Plugin {
    private static final String TAG = "OmiLlm";
    private static final Object STATE_LOCK = new Object();
    private static volatile boolean chatLoaded = false;
    private static volatile boolean embedLoaded = false;
    private static volatile String lastError = null;

    private final ExecutorService prepareExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService generateExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService embedExecutor = Executors.newSingleThreadExecutor();
    private final Set<String> cancelled = Collections.synchronizedSet(new HashSet<>());
    private volatile String activeRequest = null;

    static int threadCount() {
        int cores = Runtime.getRuntime().availableProcessors();
        // Phones mix fast and efficiency cores; about half the cores (the fast ones) is quickest.
        return Math.max(2, Math.min(6, cores >= 8 ? 4 : cores - 1));
    }

    private int contextSize() {
        ActivityManager manager = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
        manager.getMemoryInfo(info);
        return info.totalMem >= 5L * 1024 * 1024 * 1024 ? 4096 : 3072;
    }

    private void ensureLoaded() throws Exception {
        synchronized (STATE_LOCK) {
            if (chatLoaded && embedLoaded) return;
            Context context = getContext();
            JSObject copying = new JSObject();
            copying.put("stage", "copy");
            copying.put("percent", 0);
            final long chatSize = ModelStore.assetSize(context, ModelStore.CHAT);
            final long embedSize = ModelStore.assetSize(context, ModelStore.EMBED);
            final long total = chatSize + embedSize;
            if (!ModelStore.isReady(context, ModelStore.CHAT) || !ModelStore.isReady(context, ModelStore.EMBED)) {
                notifyListeners("prepareProgress", copying);
            }
            File chat = ModelStore.ensure(context, ModelStore.CHAT, (model, copied, size) -> {
                JSObject event = new JSObject();
                event.put("stage", "copy");
                event.put("percent", total > 0 ? copied * 100.0 / total : 100);
                notifyListeners("prepareProgress", event);
            });
            File embed = ModelStore.ensure(context, ModelStore.EMBED, (model, copied, size) -> {
                JSObject event = new JSObject();
                event.put("stage", "copy");
                event.put("percent", total > 0 ? (chatSize + copied) * 100.0 / total : 100);
                notifyListeners("prepareProgress", event);
            });
            JSObject loading = new JSObject();
            loading.put("stage", "load");
            notifyListeners("prepareProgress", loading);
            if (!chatLoaded) {
                ModelStore.prefetch(chat);
                if (!LlamaNative.loadChat(chat.getAbsolutePath(), contextSize(), threadCount())) {
                    throw new IllegalStateException("The on-device chat model could not be loaded.");
                }
                chatLoaded = true;
            }
            if (!embedLoaded) {
                ModelStore.prefetch(embed);
                if (!LlamaNative.loadEmbed(embed.getAbsolutePath(), threadCount())) {
                    throw new IllegalStateException("The on-device embedding model could not be loaded.");
                }
                embedLoaded = true;
            }
            lastError = null;
        }
    }

    @PluginMethod
    public void prepare(PluginCall call) {
        prepareExecutor.submit(() -> {
            try {
                ensureLoaded();
                JSObject result = new JSObject();
                result.put("ready", true);
                result.put("threads", threadCount());
                call.resolve(result);
            } catch (Throwable error) {
                lastError = error.getMessage();
                Log.e(TAG, "Model preparation failed", error);
                call.reject(error.getMessage() == null ? "The on-device AI could not start." : error.getMessage());
            }
        });
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ready", chatLoaded && embedLoaded);
        result.put("chatLoaded", chatLoaded);
        result.put("embedLoaded", embedLoaded);
        result.put("installed", ModelStore.isReady(getContext(), ModelStore.CHAT) && ModelStore.isReady(getContext(), ModelStore.EMBED));
        result.put("threads", threadCount());
        if (lastError != null) result.put("error", lastError);
        call.resolve(result);
    }

    @PluginMethod
    public void generate(PluginCall call) {
        final String requestId = call.getString("requestId", "");
        generateExecutor.submit(() -> {
            if (cancelled.remove(requestId)) {
                call.reject("The local model request was cancelled.", "ABORTED");
                return;
            }
            activeRequest = requestId;
            try {
                ensureLoaded();
                JSArray messages = call.getArray("messages", new JSArray());
                String[] roles = new String[messages.length()];
                String[] contents = new String[messages.length()];
                for (int index = 0; index < messages.length(); index++) {
                    JSONObject message = messages.getJSONObject(index);
                    roles[index] = message.optString("role", "user");
                    contents[index] = message.optString("content", "");
                }
                byte[] templated = LlamaNative.applyTemplate(roles, contents);
                if (templated == null) throw new IllegalStateException("The on-device model is not loaded.");
                String prompt = new String(templated, StandardCharsets.UTF_8);
                JSArray stopsArray = call.getArray("stop", new JSArray());
                String[] stops = new String[stopsArray.length()];
                for (int index = 0; index < stops.length; index++) stops[index] = stopsArray.getString(index);
                final StringBuilder text = new StringBuilder();
                long started = System.currentTimeMillis();
                String stats = LlamaNative.generate(
                    prompt,
                    call.getString("grammar", ""),
                    call.getFloat("temperature", 0.7f),
                    call.getFloat("topP", 0.9f),
                    call.getInt("topK", 40),
                    call.getFloat("repeatPenalty", 1.1f),
                    call.getInt("maxTokens", 512),
                    call.getInt("seed", -1),
                    stops,
                    utf8 -> {
                        String piece = new String(utf8, StandardCharsets.UTF_8);
                        text.append(piece);
                        JSObject event = new JSObject();
                        event.put("requestId", requestId);
                        event.put("text", piece);
                        notifyListeners("token", event);
                        return !cancelled.contains(requestId);
                    });
                JSONObject parsed = new JSONObject(stats);
                if (parsed.has("error")) throw new IllegalStateException(parsed.getString("error"));
                if (cancelled.remove(requestId) || "abort".equals(parsed.optString("stopReason"))) {
                    call.reject("The local model request was cancelled.", "ABORTED");
                    return;
                }
                JSObject result = new JSObject();
                result.put("text", text.toString());
                result.put("stopReason", parsed.optString("stopReason", "stop"));
                result.put("promptTokens", parsed.optInt("promptTokens"));
                result.put("completionTokens", parsed.optInt("completionTokens"));
                result.put("durationMs", System.currentTimeMillis() - started);
                call.resolve(result);
            } catch (Throwable error) {
                Log.e(TAG, "Generation failed", error);
                call.reject(error.getMessage() == null ? "The on-device model failed." : error.getMessage());
            } finally {
                activeRequest = null;
            }
        });
    }

    @PluginMethod
    public void abort(PluginCall call) {
        String requestId = call.getString("requestId", "");
        cancelled.add(requestId);
        if (requestId.equals(activeRequest)) LlamaNative.abort();
        call.resolve();
    }

    @PluginMethod
    public void embed(PluginCall call) {
        embedExecutor.submit(() -> {
            try {
                ensureLoaded();
                JSArray texts = call.getArray("texts", new JSArray());
                JSONArray embeddings = new JSONArray();
                for (int index = 0; index < texts.length(); index++) {
                    float[] vector = LlamaNative.embed(texts.getString(index));
                    if (vector == null) throw new IllegalStateException("The on-device embedding model failed.");
                    JSONArray values = new JSONArray();
                    for (float value : vector) values.put((double) value);
                    embeddings.put(values);
                }
                JSObject result = new JSObject();
                result.put("embeddings", embeddings);
                call.resolve(result);
            } catch (Throwable error) {
                Log.e(TAG, "Embedding failed", error);
                call.reject(error.getMessage() == null ? "The on-device embedding model failed." : error.getMessage());
            }
        });
    }
}
