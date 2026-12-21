// On-device speech for the OMI coach (replaces project/server/speech.js). Whisper transcription and
// Piper voices run natively through sherpa-onnx inside the APK; Telugu speech output uses Android's
// on-device voice. Lip-sync mouth cues are derived from the audio energy, as the desktop Piper worker
// does when phoneme timings are unavailable.
import { Buffer } from 'buffer';
import { AppError } from '../../../../project/server/errors.js';
import * as vfs from '../node/vfs.js';
import { speechCapabilities, synthesizeWav, transcribeWav } from '../native/speech.js';
import { config } from './env.js';

const LIP_SYNC_RETENTION_MS = 60 * 60 * 1000;
const MIN_CUE_SECONDS = 0.06;

function speechLanguage(value) {
  if (value === undefined || value === null) return 'auto';
  if (typeof value !== 'string') throw new AppError(400, 'INVALID_SPEECH_LANGUAGE', 'Choose a supported language code or auto-detect.');
  const language = value.trim().toLowerCase();
  if (!language || language === 'auto') return 'auto';
  const names = { english: 'en', hindi: 'hi', telugu: 'te' };
  if (names[language]) return names[language];
  const match = language.match(/^([a-z]{2,3})(?:-[a-z]{2,8})?$/u);
  if (match) return match[1];
  throw new AppError(400, 'INVALID_SPEECH_LANGUAGE', 'Choose a supported language code or auto-detect.');
}

function pcmFromWav(wav) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let offset = 12;
  let sampleRate = 22050;
  let channels = 1;
  let bits = 16;
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    }
    if (id === 'data') {
      const frames = Math.floor(Math.min(size, view.byteLength - offset - 8) / (bits / 8) / channels);
      const samples = new Float32Array(frames);
      for (let index = 0; index < frames; index += 1) {
        const position = offset + 8 + index * channels * (bits / 8);
        samples[index] = bits === 16 ? view.getInt16(position, true) / 32768 : (view.getUint8(position) - 128) / 128;
      }
      return { samples, sampleRate };
    }
    offset += 8 + size + (size % 2);
  }
  return { samples: new Float32Array(0), sampleRate };
}

export function energyMouthCues(wav) {
  const { samples, sampleRate } = pcmFromWav(wav);
  const frame = Math.max(1, Math.floor(sampleRate * 0.04));
  const cues = [];
  for (let start = 0; start < samples.length; start += frame) {
    const end = Math.min(samples.length, start + frame);
    let sum = 0;
    for (let index = start; index < end; index += 1) sum += samples[index] * samples[index];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    const value = rms < 0.02 ? 'X' : rms < 0.07 ? 'B' : rms < 0.15 ? 'C' : 'D';
    const begin = start / sampleRate;
    const finish = end / sampleRate;
    const last = cues[cues.length - 1];
    if (last && last.value === value) last.end = finish;
    else cues.push({ start: begin, end: finish, value });
  }
  const smoothed = [];
  for (const cue of cues) {
    const previous = smoothed[smoothed.length - 1];
    if (previous && (cue.end - cue.start < MIN_CUE_SECONDS || previous.value === cue.value)) previous.end = cue.end;
    else smoothed.push({ ...cue });
  }
  return smoothed.map((cue) => ({ start: Math.round(cue.start * 1000) / 1000, end: Math.round(cue.end * 1000) / 1000, value: cue.value }));
}

function validWav(wav) {
  return wav.length >= 44 && wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 12) === 'WAVE';
}

export function createSpeechService() {
  const lipSyncFiles = new Map();

  async function synthesize(text, { language = 'en' } = {}) {
    const code = speechLanguage(language);
    if (!['en', 'te', 'hi'].includes(code)) {
      throw new AppError(400, 'UNSUPPORTED_SPEECH_LANGUAGE', 'Choose English, Telugu, or Hindi for speech output.');
    }
    let base64;
    try {
      base64 = await synthesizeWav(String(text).trim(), code);
    } catch (error) {
      throw new AppError(503, 'PIPER_NOT_INSTALLED', `On-device speech is unavailable: ${error.message}`);
    }
    const wav = Buffer.from(base64, 'base64');
    if (!validWav(wav)) throw new AppError(502, 'INVALID_SYNTHESIS_OUTPUT', 'The on-device voice did not produce valid WAV audio.');
    return wav;
  }

  async function cleanup() {
    const now = Date.now();
    for (const [filename, file] of lipSyncFiles) {
      if (now - file.createdAt > LIP_SYNC_RETENTION_MS) {
        lipSyncFiles.delete(filename);
        await vfs.rm(`${config.lipSyncAudioDir}/${filename}`, { force: true }).catch(() => undefined);
      }
    }
  }

  return {
    async warmup() {
      return (await speechCapabilities()).voices;
    },
    async close() {},
    async capabilities() {
      const capabilities = await speechCapabilities();
      return {
        transcription: Boolean(capabilities.transcription),
        synthesis: Boolean(capabilities.synthesis),
        voices: { en: Boolean(capabilities.voices?.en), te: Boolean(capabilities.voices?.te), hi: Boolean(capabilities.voices?.hi) },
      };
    },
    async transcribe(audioPath, { language = 'auto' } = {}) {
      const code = speechLanguage(language);
      const wav = await vfs.readFile(audioPath);
      let transcript;
      try {
        transcript = await transcribeWav(wav.toString('base64'), code);
      } catch (error) {
        throw new AppError(503, 'WHISPER_NOT_INSTALLED', `On-device transcription failed: ${error.message}`);
      }
      transcript = String(transcript || '').replace(/\[(?:BLANK_AUDIO|MUSIC|NOISE)\]/giu, '').trim();
      if (!transcript) throw new AppError(422, 'EMPTY_TRANSCRIPT', 'No speech was recognized. Speak a little louder and try again.');
      return transcript;
    },
    synthesize,
    async synthesizeWithLipSync(text, { language = 'en', ownerId, signal } = {}) {
      if (signal?.aborted) {
        const error = new Error('Local speech synthesis was cancelled.');
        error.name = 'AbortError';
        throw error;
      }
      const wav = await synthesize(text, { language });
      const filename = `${crypto.randomUUID()}.wav`;
      await vfs.writeFile(`${config.lipSyncAudioDir}/${filename}`, wav);
      lipSyncFiles.set(filename, { ownerId, createdAt: Date.now() });
      void cleanup();
      return { audioUrl: `/api/interviewer/audio/${filename}`, mouthCues: energyMouthCues(wav) };
    },
    getLipSyncAudio(filename, ownerId) {
      if (!/^[\da-f-]{36}\.wav$/iu.test(filename)) return null;
      const file = lipSyncFiles.get(filename);
      if (!file || file.ownerId !== ownerId || Date.now() - file.createdAt > LIP_SYNC_RETENTION_MS) return null;
      return `${config.lipSyncAudioDir}/${filename}`;
    },
  };
}

export const speech = createSpeechService();
