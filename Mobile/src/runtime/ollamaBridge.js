// Answers the Ollama HTTP API (http://127.0.0.1:11434/api/*) inside the app, backed by the llama.cpp
// models bundled in the APK. The coach's own Ollama client (project/server/ollama.js) therefore runs
// unchanged on the phone, with its prompts, retries, language checks, and streaming behaviour.
import { SchemaConverter } from './vendor/json-schema-to-grammar.mjs';
import jsonGrammar from './vendor/json.gbnf?raw';
import * as llm from './native/llm.js';
import { DEVICE_CHAT_MODEL, DEVICE_EMBED_MODEL } from './coach/env.js';
import { isNativeApp } from './native/platform.js';

// Browser test mode (not on a phone): forward to the developer's local Ollama with a stand-in model.
const DESKTOP_CHAT_MODEL = import.meta.env.VITE_DESKTOP_TEST_MODEL || 'qwen2.5:3b';

const encoder = new TextEncoder();
let generationQueue = Promise.resolve();

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function sameModel(left, right) {
  return left === right || left === `${right}:latest` || right === `${left}:latest`;
}

function modelEntry(name, family, size) {
  return {
    name,
    model: name,
    modified_at: new Date(0).toISOString(),
    size,
    digest: name,
    details: { format: 'gguf', family, parameter_size: family === 'qwen2' ? '1.5B' : '137M', quantization_level: 'Q4_K_M' },
  };
}

const MODELS = [
  modelEntry(DEVICE_CHAT_MODEL, 'qwen2', 1_117_320_736),
  modelEntry(DEVICE_EMBED_MODEL, 'nomic-bert', 84_106_624),
];

export function grammarForFormat(format) {
  if (!format) return '';
  if (format === 'json') return jsonGrammar;
  if (typeof format !== 'object') return '';
  const converter = new SchemaConverter({ prop_order: {}, allow_fetch: false, dotall: false });
  converter.visit(format, '');
  return converter.formatGrammar();
}

// Ollama serializes requests per model; the phone has one llama.cpp context, so do the same.
function exclusive(operation) {
  const run = generationQueue.then(operation, operation);
  generationQueue = run.catch(() => undefined);
  return run;
}

const embeddingCacheName = 'omi-embedding-cache';
let embeddingDatabase;

function openEmbeddingCache() {
  if (!embeddingDatabase) {
    embeddingDatabase = new Promise((resolve, reject) => {
      const request = indexedDB.open(embeddingCacheName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('vectors');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(() => null);
  }
  return embeddingDatabase;
}

async function cacheKey(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${DEVICE_EMBED_MODEL}\u0000${text}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function cachedEmbeddings(texts) {
  const database = await openEmbeddingCache();
  const keys = await Promise.all(texts.map(cacheKey));
  const results = new Array(texts.length).fill(null);
  if (database) {
    await new Promise((resolve) => {
      const tx = database.transaction('vectors', 'readonly');
      keys.forEach((key, index) => {
        const request = tx.objectStore('vectors').get(key);
        request.onsuccess = () => {
          if (request.result) results[index] = Array.from(request.result);
        };
      });
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }
  const missing = results.map((value, index) => (value ? -1 : index)).filter((index) => index >= 0);
  if (missing.length) {
    const computed = await exclusive(() => llm.embed(missing.map((index) => texts[index])));
    missing.forEach((textIndex, index) => { results[textIndex] = computed[index]; });
    if (database) {
      const tx = database.transaction('vectors', 'readwrite');
      missing.forEach((textIndex) => tx.objectStore('vectors').put(new Float32Array(results[textIndex]), keys[textIndex]));
    }
  }
  return results;
}

async function handleChat(body, signal) {
  if (!sameModel(body.model || DEVICE_CHAT_MODEL, DEVICE_CHAT_MODEL)) {
    return jsonResponse({ error: `model "${body.model}" not found, try pulling it first` }, 404);
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const grammar = grammarForFormat(body.format);
  const options = body.options || {};
  const started = performance.now();
  const stream = body.stream !== false;

  // Ollama treats num_predict 1 with an empty prompt as a warm-up; preparing the model is enough.
  if (options.num_predict === 1) {
    await llm.prepareModels();
    const done = { model: DEVICE_CHAT_MODEL, created_at: new Date().toISOString(), message: { role: 'assistant', content: 'Hi' }, done: true, done_reason: 'length' };
    return stream
      ? new Response(`${JSON.stringify({ ...done, done: false })}\n${JSON.stringify({ ...done, message: { role: 'assistant', content: '' } })}\n`, { headers: { 'content-type': 'application/x-ndjson' } })
      : jsonResponse(done);
  }

  if (!stream) {
    const result = await exclusive(() => llm.generate({ messages, grammar, options, signal }));
    return jsonResponse({
      model: DEVICE_CHAT_MODEL,
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content: result.text },
      done: true,
      done_reason: result.stopReason || 'stop',
      total_duration: Math.round((performance.now() - started) * 1e6),
      prompt_eval_count: result.promptTokens,
      eval_count: result.completionTokens,
    });
  }

  let controller;
  const output = new ReadableStream({
    start(streamController) { controller = streamController; },
  });
  const line = (value) => {
    try {
      controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
    } catch {
      // The reader stopped listening.
    }
  };
  void exclusive(() => llm.generate({
    messages,
    grammar,
    options,
    signal,
    onToken(text) {
      line({ model: DEVICE_CHAT_MODEL, created_at: new Date().toISOString(), message: { role: 'assistant', content: text }, done: false });
    },
  })).then((result) => {
    line({
      model: DEVICE_CHAT_MODEL,
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content: '' },
      done: true,
      done_reason: result.stopReason || 'stop',
      total_duration: Math.round((performance.now() - started) * 1e6),
      prompt_eval_count: result.promptTokens,
      eval_count: result.completionTokens,
    });
    controller.close();
  }, (error) => {
    if (error?.name === 'AbortError' || signal?.aborted) {
      try { controller.close(); } catch { /* closed */ }
      return;
    }
    line({ error: error.message || 'The on-device model failed.' });
    try { controller.close(); } catch { /* closed */ }
  });
  return new Response(output, { headers: { 'content-type': 'application/x-ndjson' } });
}

async function forwardToDesktop(pathname, method, payload, signal, fetchImpl) {
  const model = pathname.startsWith('/api/embed') ? DEVICE_EMBED_MODEL : DESKTOP_CHAT_MODEL;
  const { format, ...rest } = payload;
  return fetchImpl(`http://127.0.0.1:11434${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...rest, ...(format ? { format } : {}), model }),
    signal,
  });
}

export async function handleOllamaRequest({ method, url, body, signal, fetchImpl = fetch }) {
  const { pathname } = new URL(url);
  const payload = typeof body === 'string' && body ? JSON.parse(body) : {};
  if (pathname === '/api/tags' && method === 'GET') return jsonResponse({ models: MODELS });
  if (!isNativeApp() && ['/api/chat', '/api/embed'].includes(pathname)) {
    return forwardToDesktop(pathname, method, payload, signal, fetchImpl);
  }
  if (pathname === '/api/ps' && method === 'GET') {
    const status = await llm.modelStatus().catch(() => ({}));
    return jsonResponse({ models: status.ready ? MODELS.map((model) => ({ ...model, expires_at: new Date(Date.now() + 86_400_000).toISOString() })) : [] });
  }
  if (pathname === '/api/version') return jsonResponse({ version: 'omi-mobile' });
  if (pathname === '/api/show' && method === 'POST') {
    const model = MODELS.find((item) => sameModel(item.name, payload.model || payload.name));
    return model ? jsonResponse({ details: model.details, capabilities: model.name === DEVICE_EMBED_MODEL ? ['embedding'] : ['completion'] }) : jsonResponse({ error: 'model not found' }, 404);
  }
  if (pathname === '/api/generate' && method === 'POST') {
    // Only used to unload models (keep_alive 0) or to warm one; the phone keeps its model loaded.
    return jsonResponse({ model: payload.model, response: '', done: true, done_reason: 'unload' });
  }
  if ((pathname === '/api/embed' || pathname === '/api/embeddings') && method === 'POST') {
    const input = payload.input ?? payload.prompt;
    const texts = Array.isArray(input) ? input : [input];
    const embeddings = await cachedEmbeddings(texts.map((text) => String(text ?? '')));
    return pathname === '/api/embeddings'
      ? jsonResponse({ embedding: embeddings[0] })
      : jsonResponse({ model: DEVICE_EMBED_MODEL, embeddings });
  }
  if (pathname === '/api/chat' && method === 'POST') return handleChat(payload, signal);
  return jsonResponse({ error: 'not found' }, 404);
}
