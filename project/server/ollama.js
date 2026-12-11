import { AppError } from './errors.js';
import { config } from './env.js';

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

function finalChatContent(content) {
  const closeIndex = content.lastIndexOf(THINK_CLOSE);
  const openIndex = content.indexOf(THINK_OPEN);
  if (closeIndex >= 0 && (openIndex < 0 || closeIndex >= openIndex)) {
    return content.slice(closeIndex + THINK_CLOSE.length).trim();
  }
  if (openIndex >= 0) return content.slice(0, openIndex).trim();
  return content.trim();
}

function sameModelName(left, right) {
  return left === right || left === `${right}:latest` || right === `${left}:latest`;
}

function createAnswerFilter(onToken) {
  let pending = '';
  let mode = 'unknown';

  function emit(text) {
    if (text) onToken(text);
  }

  function drain() {
    while (true) {
      if (mode === 'unknown') {
        const openIndex = pending.indexOf(THINK_OPEN);
        const closeIndex = pending.indexOf(THINK_CLOSE);
        if (openIndex >= 0 && (closeIndex < 0 || openIndex < closeIndex)) {
          emit(pending.slice(0, openIndex));
          pending = pending.slice(openIndex + THINK_OPEN.length);
          mode = 'thinking';
          continue;
        }
        if (closeIndex >= 0) {
          pending = pending.slice(closeIndex + THINK_CLOSE.length);
          mode = 'answer';
          continue;
        }
        // Hold back only while the reply could still be opening a reasoning block; otherwise stream
        // answer text immediately instead of waiting for a marker that may never arrive.
        const start = pending.trimStart();
        if (!start || THINK_OPEN.startsWith(start) || THINK_CLOSE.startsWith(start)) return;
        mode = 'answer';
        continue;
      }

      if (mode === 'thinking') {
        const closeIndex = pending.indexOf(THINK_CLOSE);
        if (closeIndex < 0) return;
        pending = pending.slice(closeIndex + THINK_CLOSE.length);
        mode = 'answer';
        continue;
      }

      const openIndex = pending.indexOf(THINK_OPEN);
      if (openIndex >= 0) {
        emit(pending.slice(0, openIndex));
        pending = pending.slice(openIndex + THINK_OPEN.length);
        mode = 'thinking';
        continue;
      }

      let heldLength = 0;
      for (let length = 1; length < THINK_OPEN.length; length += 1) {
        if (pending.endsWith(THINK_OPEN.slice(0, length))) heldLength = length;
      }
      emit(pending.slice(0, pending.length - heldLength));
      pending = pending.slice(pending.length - heldLength);
      return;
    }
  }

  return {
    push(text) {
      pending += text;
      drain();
    },
    finish() {
      drain();
      if (mode !== 'thinking') emit(pending);
      pending = '';
    }
  };
}

function createJsonStringFilter(fieldName, onToken) {
  const marker = JSON.stringify(fieldName);
  let pending = '';
  let started = false;
  let finished = false;
  let escaped = false;
  let unicodeDigits = null;

  function push(text) {
    if (finished) return;
    pending += text;
    if (!started) {
      const markerIndex = pending.indexOf(marker);
      if (markerIndex < 0) {
        pending = pending.slice(-(marker.length - 1));
        return;
      }
      const colonIndex = pending.indexOf(':', markerIndex + marker.length);
      if (colonIndex < 0) {
        pending = pending.slice(markerIndex);
        return;
      }
      let valueIndex = colonIndex + 1;
      while (/\s/u.test(pending[valueIndex] || '') && valueIndex < pending.length) valueIndex += 1;
      if (valueIndex >= pending.length) {
        pending = pending.slice(markerIndex);
        return;
      }
      if (pending[valueIndex] !== '"') {
        throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid answer format.');
      }
      pending = pending.slice(valueIndex + 1);
      started = true;
    }

    let consumed = 0;
    while (consumed < pending.length) {
      const character = pending[consumed];
      if (unicodeDigits !== null) {
        if (!/[0-9a-f]/iu.test(character)) {
          throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid answer format.');
        }
        unicodeDigits += character;
        if (unicodeDigits.length === 4) {
          onToken(String.fromCharCode(Number.parseInt(unicodeDigits, 16)));
          unicodeDigits = null;
        }
        consumed += 1;
        continue;
      }
      if (escaped) {
        escaped = false;
        if (character === 'u') {
          unicodeDigits = '';
        } else {
          const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
          if (!Object.hasOwn(escapes, character)) {
            throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid answer format.');
          }
          onToken(escapes[character]);
        }
        consumed += 1;
        continue;
      }
      if (character === '\\') {
        escaped = true;
        consumed += 1;
        continue;
      }
      if (character === '"') {
        finished = true;
        consumed += 1;
        break;
      }
      onToken(character);
      consumed += 1;
    }
    pending = pending.slice(consumed);
  }

  return {
    push,
    // `truncated` means the model stopped at its token limit. An answer that had already started
    // is kept as it is (it has been shown to the user) instead of failing the whole request.
    finish({ truncated = false } = {}) {
      if (truncated && started) return;
      if (!started || !finished || escaped || unicodeDigits !== null) {
        throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an incomplete answer.');
      }
    }
  };
}

export function createOllamaClient({
  baseUrl = config.ollamaBaseUrl,
  chatModel = config.chatModel,
  languageModels = config.languageModels,
  embeddingModel = config.embeddingModel,
  fetchImpl = fetch
} = {}) {
  const embeddingCache = new Map();
  const maxCachedEmbeddings = 256;
  const chatModels = new Set([
    chatModel,
    config.interviewerModel,
    config.interviewerFallbackModel,
    'omi-qwen3-interview-finetuned:latest',
    'qwen2.5vl:3b',
    ...Object.values(languageModels || {})
  ].filter(Boolean));
  let operationQueue = Promise.resolve();

  function modelForLanguage(language) {
    return languageModels?.[language] || chatModel;
  }

  function languagePrompt(messages, language, retry = false, strictTelugu = false) {
    if (!['te', 'hi'].includes(language)) return messages;
    const instruction = language === 'te'
      ? strictTelugu
        ? 'Reply only in Telugu script. Convert every English technical term and acronym into Telugu script. Do not use English words or Romanized Telugu. For example, write React as రియాక్ట్, JavaScript as జావాస్క్రిప్ట్, API as ఏపీఐ, REST API as రెస్ట్ ఏపీఐ, and UI as యూఐ.'
        : 'Reply only in Telugu using Telugu script. Never write Telugu with Latin letters. Keep replies short and simple; common technical terms may remain in English.'
      : 'Reply only in Hindi using Devanagari script. Never write Hindi with Latin letters. Keep replies short and simple; common technical terms may remain in English.';
    const retryInstruction = retry
      ? strictTelugu
        ? '\nYour previous draft failed language validation (less than 60% Telugu letters or Latin text was present). Answer the original question again from scratch. The reply must contain zero ASCII letters. Write React as రియాక్ట్, JavaScript as జావాస్క్రిప్ట్, API as ఏపీఐ, REST API as రెస్ట్ ఏపీఐ, and UI as యూజర్ ఇంటర్‌ఫేస్. Do not copy Latin-script text. మీ గత జవాబులో తెలుగు అక్షరాల వాటా 60% కంటే తక్కువగా ఉంది లేదా లాటిన్ అక్షరాలు ఉన్నాయి. అసలు ప్రశ్నకు మొదటి నుంచి పూర్తిగా తెలుగు లిపిలోనే జవాబివ్వండి.'
        : '\nYour previous answer did not satisfy the required native script. Rewrite the entire response in the required script. Do not output ???.'
      : '';
    const systemIndex = messages.findIndex((message) => message.role === 'system');
    if (systemIndex < 0) return [{ role: 'system', content: `${instruction}${retryInstruction}` }, ...messages];
    return messages.map((message, index) => index === systemIndex
      ? { ...message, content: `${instruction}\n${message.content}${retryInstruction}` }
      : message);
  }

  function validLanguageResponse(content, language) {
    const nativeScript = language === 'te'
      ? /[\u0c00-\u0c7f]/gu
      : language === 'hi'
        ? /[\u0900-\u097f]/gu
        : null;
    if (nativeScript) {
      const nativeLetters = (content.match(nativeScript) || []).length;
      const allLetters = (content.match(/\p{L}/gu) || []).length;
      return nativeLetters > 0
        && nativeLetters >= allLetters * 0.5
        && !/\?{3,}/u.test(content);
    }
    return true;
  }

  // The reply must be mostly Telugu script, but a short technical term the model keeps in English
  // (for example "API" or "useState") is accepted. Rejecting any Latin letter made 4B models fail
  // the first sentence often, which aborted generation and re-ran the whole prompt from scratch.
  function validTeluguResponse(content) {
    const allLetters = (content.match(/\p{L}/gu) || []).length;
    const teluguLetters = (content.match(/[\u0c00-\u0c7f]/gu) || [])
      .filter((letter) => /\p{L}/u.test(letter)).length;
    return allLetters > 0
      && teluguLetters >= allLetters * 0.6
      && !/\?{3,}/u.test(content);
  }

  function fallbackMessage(language) {
    if (language === 'te') return 'తెలుగు మోడల్ అందుబాటులో లేదు; తెలుగు సమాధానం కోసం మరో స్థానిక మోడల్‌ను ఉపయోగిస్తున్నాం.';
    if (language === 'hi') return 'हिन्दी मॉडल उपलब्ध नहीं है; हिन्दी में उत्तर देने के लिए दूसरा स्थानीय मॉडल इस्तेमाल कर रहे हैं।';
    return 'The selected local model is unavailable; continuing with the English model.';
  }

  async function runningModelNames() {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(5000) });
    } catch (error) {
      throw new AppError(503, 'OLLAMA_OFFLINE', `Could not check running Ollama models: ${error.message}`);
    }
    if (!response.ok) {
      throw new AppError(502, 'OLLAMA_ERROR', `Could not check running Ollama models (${response.status}).`);
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an unreadable running-model list.');
    }
    if (!Array.isArray(data.models)) {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid running-model list.');
    }
    return data.models
      .map((model) => model?.name)
      .filter((name) => typeof name === 'string');
  }

  async function withExclusiveModel(modelName, operation) {
    const previousOperation = operationQueue;
    let releaseOperation;
    operationQueue = new Promise((resolve) => { releaseOperation = resolve; });
    await previousOperation;
    try {
      if (modelName !== embeddingModel) chatModels.add(modelName);
      await requireModel(modelName);
      const running = await runningModelNames();
      const unrelatedModels = running.filter((name) => (
        !sameModelName(name, modelName)
        && !sameModelName(name, embeddingModel)
        && ![...chatModels].some((managedModel) => sameModelName(name, managedModel))
      ));
      if (unrelatedModels.length) {
        throw new AppError(409, 'MODEL_MEMORY_BUSY', 'Another Ollama model is using memory. Close it and retry this local response.');
      }
      return await operation();
    } finally {
      releaseOperation();
    }
  }

  function cacheEmbedding(key, text, vector) {
    if (text.length > 500) return;
    if (embeddingCache.has(key)) embeddingCache.delete(key);
    embeddingCache.set(key, [...vector]);
    if (embeddingCache.size > maxCachedEmbeddings) {
      embeddingCache.delete(embeddingCache.keys().next().value);
    }
  }

  async function request(endpoint, body, { signal } = {}) {
    let response;
    try {
      const timeoutSignal = AbortSignal.timeout(180_000);
      response = await fetchImpl(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new AppError(503, 'OLLAMA_OFFLINE', 'Ollama is not running on this computer.');
    }

    if (!response.ok) {
      const detail = await response.text();
      if (/model .* not found|pull model/i.test(detail)) {
        throw new AppError(503, 'MODEL_MISSING', `Required local model is missing. Run: ollama pull ${body.model}`);
      }
      throw new AppError(502, 'OLLAMA_ERROR', `Ollama request failed (${response.status}): ${detail.slice(0, 300)}`);
    }
    return response;
  }

  async function listModels() {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    } catch {
      throw new AppError(503, 'OLLAMA_OFFLINE', 'Ollama is not running on this computer.');
    }
    if (!response.ok) {
      throw new AppError(502, 'OLLAMA_ERROR', `Could not check Ollama models (${response.status}).`);
    }
    const data = await response.json();
    return (data.models || []).map((model) => model.name);
  }

  async function unloadModels(modelNames) {
    const names = new Set(modelNames.filter((name) => typeof name === 'string' && name.trim()));
    if (!names.size) return;

    let response;
    try {
      response = await fetchImpl(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(5000) });
    } catch (error) {
      throw new AppError(503, 'OLLAMA_OFFLINE', `Could not check running Ollama models: ${error.message}`);
    }
    if (!response.ok) {
      throw new AppError(502, 'OLLAMA_ERROR', `Could not check running Ollama models (${response.status}).`);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an unreadable running-model list.');
    }
    if (!Array.isArray(data.models)) {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid running-model list.');
    }

    for (const model of data.models) {
      if (typeof model?.name !== 'string' || !names.has(model.name)) continue;
      let unloadResponse;
      try {
        unloadResponse = await fetchImpl(`${baseUrl}/api/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: model.name, prompt: '', stream: false, keep_alive: 0 }),
          signal: AbortSignal.timeout(30000)
        });
      } catch (error) {
        throw new AppError(503, 'OLLAMA_OFFLINE', `Could not release local model ${model.name}: ${error.message}`);
      }
      if (!unloadResponse.ok) {
        const detail = await unloadResponse.text();
        throw new AppError(502, 'OLLAMA_ERROR', `Could not release local model ${model.name} (${unloadResponse.status}): ${detail.slice(0, 200)}`);
      }
      await unloadResponse.text();
    }
  }

  async function requireModel(modelName) {
    const models = await listModels();
    const available = models.some((name) => name === modelName || name === `${modelName}:latest`);
    if (!available) {
      throw new AppError(503, 'MODEL_MISSING', `Required local model is missing. Run: ollama pull ${modelName}`);
    }
  }

  async function isModelRunning(modelName) {
    const running = await runningModelNames();
    return running.some((name) => sameModelName(name, modelName));
  }

  async function embed(texts, { ownerId = 'system' } = {}) {
    const results = new Array(texts.length);
    const missing = [];
    for (let index = 0; index < texts.length; index += 1) {
      const text = texts[index];
      const key = `${ownerId}\u0000${text}`;
      const cached = typeof text === 'string' && text.length <= 500
        ? embeddingCache.get(key)
        : null;
      if (cached) {
        embeddingCache.delete(key);
        embeddingCache.set(key, cached);
        results[index] = [...cached];
      } else {
        const existing = missing.find((entry) => entry.text === text && entry.ownerId === ownerId);
        if (existing) existing.indexes.push(index);
        else missing.push({ text, ownerId, indexes: [index] });
      }
    }
    if (missing.length === 0) return results;

    const result = await withExclusiveModel(embeddingModel, async () => {
      const response = await request('/api/embed', {
        model: embeddingModel,
        input: missing.map((item) => item.text),
        keep_alive: '30m'
      });
      return response.json();
    });
    if (!Array.isArray(result.embeddings)
      || result.embeddings.length !== missing.length
      || result.embeddings.some((embedding) => (
        !Array.isArray(embedding)
        || embedding.length === 0
        || !embedding.every(Number.isFinite)
      ))) {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid embedding response.');
    }
    for (let index = 0; index < missing.length; index += 1) {
      const item = missing[index];
      const embedding = result.embeddings[index];
      cacheEmbedding(`${item.ownerId}\u0000${item.text}`, item.text, embedding);
      for (const resultIndex of item.indexes) results[resultIndex] = [...embedding];
    }
    return results;
  }

  async function chat(messages, {
    format,
    options,
    think = false,
    model,
    language = 'en',
    enforceLanguage = true,
    fallbackModel = languageModels?.en || chatModel,
    onFallback,
    signal,
    keepAlive = '30m'
  } = {}) {
    const selectedModel = model || modelForLanguage(language);
    const callModel = async (targetModel, requestMessages) => withExclusiveModel(targetModel, async () => {
      const response = await request('/api/chat', {
        model: targetModel,
        messages: requestMessages,
        stream: false,
        think,
        keep_alive: keepAlive,
        ...(format ? { format } : {}),
        ...(options ? { options } : {})
      }, { signal });
      const result = await response.json();
      if (typeof result.message?.content !== 'string') {
        throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid chat response.');
      }
      return finalChatContent(result.message.content);
    });

    if (!['te', 'hi'].includes(language) || !enforceLanguage) {
      try {
        return await callModel(selectedModel, enforceLanguage ? languagePrompt(messages, language) : messages);
      } catch (error) {
        if (signal?.aborted || selectedModel === fallbackModel) throw error;
        await onFallback?.(fallbackMessage(language));
        return callModel(fallbackModel, messages);
      }
    }

    try {
      const firstResponse = await callModel(selectedModel, languagePrompt(messages, language));
      if (validLanguageResponse(firstResponse, language)) return firstResponse;
      const retriedResponse = await callModel(selectedModel, languagePrompt([
        ...messages,
        { role: 'assistant', content: firstResponse },
        { role: 'user', content: 'Rewrite your complete answer in the required native script only.' }
      ], language, true));
      if (validLanguageResponse(retriedResponse, language)) return retriedResponse;
    } catch (error) {
      if (signal?.aborted || selectedModel === fallbackModel) throw error;
    }
    if (selectedModel === fallbackModel) {
      throw new AppError(502, 'INVALID_LANGUAGE_RESPONSE', 'The local model did not return a valid response in the requested script.');
    }
    await onFallback?.(fallbackMessage(language));
    const fallbackResponse = await callModel(fallbackModel, languagePrompt(messages, language));
    if (validLanguageResponse(fallbackResponse, language)) return fallbackResponse;
    const fallbackRetry = await callModel(fallbackModel, languagePrompt([
      ...messages,
      { role: 'assistant', content: fallbackResponse },
      { role: 'user', content: 'Rewrite your complete answer in the required native script only.' }
    ], language, true));
    if (validLanguageResponse(fallbackRetry, language)) return fallbackRetry;
    throw new AppError(502, 'INVALID_LANGUAGE_RESPONSE', 'The local model did not return a valid response in the requested script.');
  }

  async function streamChat(messages, onToken, {
    options = { num_predict: 512 },
    keepAlive = '30m',
    model,
    language = 'en',
    strictTelugu = false,
    fallbackModel = languageModels?.en || chatModel,
    onFallback,
    allowFallback = true,
    signal,
    format,
    jsonField,
    timingRequestId,
    timingStartedAt
  } = {}) {
    const selectedModel = model || modelForLanguage(language);
    const strictLanguage = ['te', 'hi'].includes(language);
    const isValidFirstSentence = (sentence) => language === 'te' && strictTelugu
      ? validTeluguResponse(sentence)
      : validLanguageResponse(sentence, language);
    let firstGeneratedTokenLogged = false;
    let firstGeneratedSentenceLogged = false;
    let generatedSentenceBuffer = '';
    async function streamOnce(targetModel, requestMessages, tokenHandler, validateLanguage = false) {
      return withExclusiveModel(targetModel, async () => {
        const attemptController = new AbortController();
        const requestSignal = signal
          ? AbortSignal.any([signal, attemptController.signal])
          : attemptController.signal;
        const response = await request('/api/chat', {
          model: targetModel,
          messages: requestMessages,
          stream: true,
          think: false,
          keep_alive: keepAlive,
          options,
          ...(format ? { format } : {})
        }, { signal: requestSignal });
        if (!response.body) {
          throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama did not provide a response stream.');
        }

        const captured = [];
        let firstSentenceBuffer = '';
        let languageMismatch = false;
        let languageValidated = !validateLanguage;
        let timings = null;
        const captureToken = (token) => {
          if (languageMismatch) return;
          captured.push(token);
          if (token && timingRequestId && Number.isFinite(timingStartedAt)) {
            if (!firstGeneratedTokenLogged) {
              firstGeneratedTokenLogged = true;
              console.info(`[ask-omi-timing] request=${timingRequestId} first token generated +${Math.round(performance.now() - timingStartedAt)}ms model=${targetModel}`);
            }
            if (!firstGeneratedSentenceLogged) {
              generatedSentenceBuffer += token;
              if (/[.!?।！？](?=\s|$)|\r?\n/u.test(generatedSentenceBuffer)) {
                firstGeneratedSentenceLogged = true;
                console.info(`[ask-omi-timing] request=${timingRequestId} first complete sentence generated +${Math.round(performance.now() - timingStartedAt)}ms model=${targetModel}`);
              }
            }
          }
          if (!languageValidated) {
            firstSentenceBuffer += token;
            const boundary = /[.!?।！？](?=\s|$)|\r?\n/u.exec(firstSentenceBuffer);
            if (!boundary) return;
            const firstSentence = firstSentenceBuffer.slice(0, boundary.index + boundary[0].length);
            if (!isValidFirstSentence(firstSentence)) {
              languageMismatch = true;
              attemptController.abort();
              return;
            }
            languageValidated = true;
            tokenHandler(firstSentenceBuffer);
            firstSentenceBuffer = '';
            return;
          }
          tokenHandler(token);
        };
        const filter = jsonField
          ? createJsonStringFilter(jsonField, captureToken)
          : createAnswerFilter(captureToken);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let pending = '';
        let truncated = false;
        function consume(event) {
          const token = event.message?.content || '';
          if (token) filter.push(token);
          if (event.done) {
            truncated = event.done_reason === 'length';
            timings = {
              ...(Number.isFinite(event.total_duration) ? { totalDurationNs: event.total_duration } : {}),
              ...(Number.isFinite(event.load_duration) ? { loadDurationNs: event.load_duration } : {}),
              ...(Number.isFinite(event.prompt_eval_duration) ? { promptEvalDurationNs: event.prompt_eval_duration } : {}),
              ...(Number.isFinite(event.eval_duration) ? { evalDurationNs: event.eval_duration } : {}),
              ...(Number.isFinite(event.prompt_eval_count) ? { promptEvalCount: event.prompt_eval_count } : {}),
              ...(Number.isFinite(event.eval_count) ? { evalCount: event.eval_count } : {})
            };
          }
        }
        try {
          while (!languageMismatch) {
            const { done, value } = await reader.read();
            pending += decoder.decode(value || new Uint8Array(), { stream: !done });
            const lines = pending.split('\n');
            pending = lines.pop() || '';
            for (const line of lines) {
              if (!line.trim()) continue;
              consume(JSON.parse(line));
              if (languageMismatch) break;
            }
            if (done || languageMismatch) break;
          }
        } catch (error) {
          if (!languageMismatch || signal?.aborted) throw error;
        }
        if (languageMismatch) {
          if (signal?.aborted) {
            const error = new Error('The local response was cancelled.');
            error.name = 'AbortError';
            throw error;
          }
          try {
            await reader.cancel();
          } catch (error) {
            if (!attemptController.signal.aborted) throw error;
          }
          return { timings, content: captured.join(''), languageMismatch: true };
        }
        if (pending.trim()) consume(JSON.parse(pending));
        filter.finish({ truncated });
        if (validateLanguage && !languageValidated) {
          if (!isValidFirstSentence(firstSentenceBuffer)) {
            return { timings, content: captured.join(''), languageMismatch: true };
          }
          languageValidated = true;
          if (firstSentenceBuffer) tokenHandler(firstSentenceBuffer);
        }
        const content = captured.join('');
        return { timings, content, languageMismatch: false };
      });
    }

    async function streamValidated(targetModel) {
      const initialResult = await streamOnce(
        targetModel,
        languagePrompt(messages, language, false, strictTelugu),
        onToken,
        strictLanguage
      );
      if (!initialResult.languageMismatch) return initialResult;

      console.info(`[ai-interviewer-language] request=${timingRequestId || 'unknown'} first ${language} sentence failed script validation; retrying once before emitting text or speech.`);
      const retryInstruction = language === 'te'
        ? 'మొదటి వాక్యాన్ని తెలుగు లిపిలో మాత్రమే రాసి, అసలు ప్రశ్నకు చిన్నగా జవాబివ్వండి.'
        : 'पहला वाक्य केवल देवनागरी लिपि में लिखें और मूल प्रश्न का संक्षिप्त उत्तर दें।';
      const retryResult = await streamOnce(
        targetModel,
        languagePrompt([
          ...messages,
          { role: 'user', content: retryInstruction }
        ], language, true, strictTelugu),
        onToken,
        strictLanguage
      );
      if (!retryResult.languageMismatch) return retryResult;
      throw new AppError(502, 'INVALID_LANGUAGE_RESPONSE', `The local model did not begin with a valid ${language === 'te' ? 'Telugu' : 'Hindi'}-script sentence after one retry.`);
    }

    try {
      return (await streamValidated(selectedModel)).timings;
    } catch (error) {
      if (!allowFallback || signal?.aborted || selectedModel === fallbackModel || error.code === 'INVALID_LANGUAGE_RESPONSE') {
        throw error;
      }
      await onFallback?.(fallbackMessage(language));
      return (await streamValidated(fallbackModel)).timings;
    }
  }

  return { listModels, unloadModels, requireModel, isModelRunning, embed, chat, streamChat, chatModel, embeddingModel };
}

export const ollama = createOllamaClient();
