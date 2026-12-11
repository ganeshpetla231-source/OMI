import { localServiceRequest, localSpeechApiBase } from '../localSpeechApi';

async function responseError(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return new Error(body?.error?.message || body?.message || `Local AI Interviewer failed (${response.status}).`);
}

export async function getInterviewerModels() {
  const response = await localServiceRequest(`${localSpeechApiBase}/interviewer/models`);
  if (!response.ok) throw await responseError(response);
  const result = await response.json();
  if (!Array.isArray(result.models)
    || (result.recommendedModel !== null && typeof result.recommendedModel !== 'string')
    || (result.visionModel !== undefined && result.visionModel !== null && typeof result.visionModel !== 'string')) {
    throw new Error('The local AI Interviewer returned invalid model settings.');
  }
  return result;
}

export async function prepareInterviewerModel(model) {
  const response = await localServiceRequest(`${localSpeechApiBase}/interviewer/warmup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  if (!response.ok) throw await responseError(response);
  const result = await response.json();
  if (result.model !== model) {
    throw new Error('The local AI Interviewer could not prepare the selected model.');
  }
  return result;
}

export async function synthesizeInterviewerSpeech(text, language = 'en', signal) {
  const response = await localServiceRequest(`${localSpeechApiBase}/interviewer/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, language }),
    signal,
  });
  if (!response.ok) throw await responseError(response);
  const result = await response.json();
  if (typeof result.text !== 'string'
    || typeof result.audioUrl !== 'string'
    || !Array.isArray(result.mouthCues)) {
    throw new Error('The local AI Interviewer returned invalid speech audio.');
  }
  return result;
}

export async function fetchInterviewerAudio(audioUrl, signal) {
  if (typeof audioUrl !== 'string' || !audioUrl.startsWith('/api/interviewer/audio/')) {
    throw new Error('The local AI Interviewer returned an invalid audio URL.');
  }
  const apiSuffix = audioUrl.slice('/api'.length);
  const apiBase = localSpeechApiBase.replace(/\/$/u, '');
  const response = await localServiceRequest(`${apiBase}${apiSuffix}`, { signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function streamInterviewerChat(payload, { signal, onEvent } = {}) {
  const response = await localServiceRequest(`${localSpeechApiBase}/interviewer/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) throw await responseError(response);
  if (!response.body) throw new Error('The local AI Interviewer did not provide a response stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';
  let dataLines = [];
  let completed = false;

  function dispatch() {
    if (!dataLines.length) {
      eventName = 'message';
      return;
    }
    const data = JSON.parse(dataLines.join('\n'));
    const event = { type: eventName, data };
    if (eventName === 'error') throw new Error(data.message || 'The local AI Interviewer could not answer.');
    onEvent?.(event);
    if (eventName === 'done') completed = true;
    eventName = 'message';
    dataLines = [];
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line) dispatch();
        else if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (done) break;
    }
    if (buffer) {
      if (buffer.startsWith('event:')) eventName = buffer.slice(6).trim();
      else if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trimStart());
    }
    dispatch();
    if (!completed) throw new Error('The local AI Interviewer stream ended before it was complete.');
  } finally {
    reader.releaseLock();
  }
}
