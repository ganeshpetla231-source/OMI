// JavaScript side of the native OmiSpeech plugin: sherpa-onnx Whisper (speech to text) and Piper
// (text to speech) bundled in the APK, plus Android's on-device voice for Telugu speech output.
import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './platform.js';

export const OmiSpeech = registerPlugin('OmiSpeech');

export async function speechCapabilities() {
  if (!isNativeApp()) return { transcription: false, synthesis: false, voices: { en: false, te: false, hi: false } };
  return OmiSpeech.capabilities();
}

export async function transcribeWav(base64Wav, language) {
  const result = await OmiSpeech.transcribe({ wav: base64Wav, language: language || 'auto' });
  return result.text || '';
}

export async function synthesizeWav(text, language) {
  const result = await OmiSpeech.synthesize({ text, language: language || 'en' });
  return result.wav;
}
