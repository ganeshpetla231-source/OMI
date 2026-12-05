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
        return;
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

export function createOllamaClient({
  baseUrl = config.ollamaBaseUrl,
  chatModel = config.chatModel,
  embeddingModel = config.embeddingModel,
  fetchImpl = fetch
} = {}) {
  const embeddingCache = new Map();
  const maxCachedEmbeddings = 256;

  function cacheEmbedding(text, vector) {
    if (text.length > 500) return;
    if (embeddingCache.has(text)) embeddingCache.delete(text);
    embeddingCache.set(text, [...vector]);
    if (embeddingCache.size > maxCachedEmbeddings) {
      embeddingCache.delete(embeddingCache.keys().next().value);
    }
  }

  async function request(endpoint, body) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000)
      });
    } catch (error) {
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

  async function requireModel(modelName) {
    const models = await listModels();
    const available = models.some((name) => name === modelName || name === `${modelName}:latest`);
    if (!available) {
      throw new AppError(503, 'MODEL_MISSING', `Required local model is missing. Run: ollama pull ${modelName}`);
    }
  }

  async function embed(texts) {
    const results = new Array(texts.length);
    const missing = [];
    for (let index = 0; index < texts.length; index += 1) {
      const text = texts[index];
      const cached = typeof text === 'string' && text.length <= 500
        ? embeddingCache.get(text)
        : null;
      if (cached) {
        embeddingCache.delete(text);
        embeddingCache.set(text, cached);
        results[index] = [...cached];
      } else {
        const existing = missing.find((entry) => entry.text === text);
        if (existing) existing.indexes.push(index);
        else missing.push({ text, indexes: [index] });
      }
    }
    if (missing.length === 0) return results;

    await requireModel(embeddingModel);
    const response = await request('/api/embed', {
      model: embeddingModel,
      input: missing.map((item) => item.text)
    });
    const result = await response.json();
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
      cacheEmbedding(item.text, embedding);
      for (const resultIndex of item.indexes) results[resultIndex] = [...embedding];
    }
    return results;
  }

  async function chat(messages, { format, options, think = false } = {}) {
    await requireModel(chatModel);
    const response = await request('/api/chat', {
      model: chatModel,
      messages,
      stream: false,
      think,
      ...(format ? { format } : {}),
      ...(options ? { options } : {})
    });
    const result = await response.json();
    if (typeof result.message?.content !== 'string') {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama returned an invalid chat response.');
    }
    return finalChatContent(result.message.content);
  }

  async function streamChat(messages, onToken, { options = { num_predict: 512 } } = {}) {
    await requireModel(chatModel);
    const response = await request('/api/chat', {
      model: chatModel,
      messages,
      stream: true,
      think: false,
      options
    });
    if (!response.body) {
      throw new AppError(502, 'OLLAMA_BAD_RESPONSE', 'Ollama did not provide a response stream.');
    }

    const filter = createAnswerFilter(onToken);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = pending.split('\n');
      pending = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        const token = event.message?.content || '';
        if (token) filter.push(token);
      }
      if (done) break;
    }
    if (pending.trim()) {
      const event = JSON.parse(pending);
      const token = event.message?.content || '';
      if (token) filter.push(token);
    }
    filter.finish();
  }

  return { listModels, requireModel, embed, chat, streamChat, chatModel, embeddingModel };
}

export const ollama = createOllamaClient();
