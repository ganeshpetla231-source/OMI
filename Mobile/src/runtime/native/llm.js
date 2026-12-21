// JavaScript side of the native OmiLlm plugin: llama.cpp running the GGUF models bundled in the APK.
import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './platform.js';

export const OmiLlm = registerPlugin('OmiLlm');

const tokenHandlers = new Map();
let listenerPromise;

function ensureTokenListener() {
  if (!listenerPromise) {
    listenerPromise = OmiLlm.addListener('token', (event) => {
      tokenHandlers.get(event.requestId)?.(event.text);
    });
  }
  return listenerPromise;
}

let preparePromise;

export function prepareModels() {
  if (!isNativeApp()) return Promise.resolve({ ready: true, desktop: true });
  if (!preparePromise) {
    preparePromise = OmiLlm.prepare().catch((error) => {
      preparePromise = undefined;
      throw error;
    });
  }
  return preparePromise;
}

export async function modelStatus() {
  if (!isNativeApp()) return { ready: true, desktop: true };
  return OmiLlm.status();
}

export function onPrepareProgress(listener) {
  if (!isNativeApp()) return { remove() {} };
  const handle = OmiLlm.addListener('prepareProgress', listener);
  return { remove: () => { void handle.then((item) => item.remove()); } };
}

export async function generate({ messages, grammar, options = {}, signal, onToken }) {
  await prepareModels();
  await ensureTokenListener();
  const requestId = crypto.randomUUID();
  tokenHandlers.set(requestId, (text) => onToken?.(text));
  const abort = () => { void OmiLlm.abort({ requestId }).catch(() => undefined); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) throw Object.assign(new Error('The local model request was cancelled.'), { name: 'AbortError' });
    return await OmiLlm.generate({
      requestId,
      messages: messages.map((message) => ({ role: String(message.role || 'user'), content: String(message.content ?? '') })),
      grammar: grammar || '',
      temperature: Number.isFinite(options.temperature) ? options.temperature : 0.7,
      topP: Number.isFinite(options.top_p) ? options.top_p : 0.9,
      topK: Number.isFinite(options.top_k) ? options.top_k : 40,
      repeatPenalty: Number.isFinite(options.repeat_penalty) ? options.repeat_penalty : 1.1,
      maxTokens: Number.isFinite(options.num_predict) && options.num_predict > 0 ? Math.min(options.num_predict, 2048) : 512,
      seed: Number.isFinite(options.seed) ? options.seed : -1,
      stop: Array.isArray(options.stop) ? options.stop.map(String) : [],
    });
  } finally {
    tokenHandlers.delete(requestId);
    signal?.removeEventListener('abort', abort);
  }
}

export async function embed(texts) {
  await prepareModels();
  const result = await OmiLlm.embed({ texts: texts.map(String) });
  return result.embeddings;
}
