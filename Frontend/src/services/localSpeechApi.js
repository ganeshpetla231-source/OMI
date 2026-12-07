import { convertRecordedAudioToWav } from '../utils/recordedAudio';

import { localServiceUrl } from '../utils/localServiceUrl';

export const localSpeechApiBase = localServiceUrl(import.meta.env.VITE_LOCAL_SPEECH_API_URL || '/coach-api');

async function responseError(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return new Error(body?.error?.message || body?.message || `Local speech service failed (${response.status}).`);
}

export async function getLocalSpeechCapabilities() {
  const response = await fetch(`${localSpeechApiBase}/speech/health`);
  if (!response.ok) throw await responseError(response);
  return response.json();
}

export async function transcribeRecordedAudio(blob, { language = 'auto', prompt = '' } = {}) {
  const wav = /^audio\/(?:x-)?wav$/iu.test(blob.type)
    ? blob
    : await convertRecordedAudioToWav(blob);
  const form = new FormData();
  form.append('audio', wav, 'answer.wav');
  form.append('language', language);
  if (typeof prompt === 'string' && prompt.trim()) form.append('prompt', prompt.trim());
  const response = await fetch(`${localSpeechApiBase}/speech/transcribe`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) throw await responseError(response);
  const result = await response.json();
  if (typeof result.transcript !== 'string' || !result.transcript.trim()) {
    throw new Error('Local Whisper returned an empty transcript.');
  }
  return result.transcript.trim();
}

export async function synthesizeLocalSpeech(text, signal) {
  const response = await fetch(`${localSpeechApiBase}/speech/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}
