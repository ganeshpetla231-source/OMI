import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
dotenv.config({ path: path.join(projectRoot, '.env') });

let backendEnv = {};
try {
  backendEnv = dotenv.parse(readFileSync(path.join(projectRoot, '..', 'Backend', '.env')));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

function cloudinaryValue(name) {
  if (Object.prototype.hasOwnProperty.call(process.env, name)) return process.env[name];
  return backendEnv[name] || '';
}

const ollamaUrl = new URL(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434');
if (!['localhost', '127.0.0.1', '[::1]'].includes(ollamaUrl.hostname)) {
  throw new Error('OLLAMA_BASE_URL must point to a local Ollama server.');
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const maxPdfMb = positiveInteger(process.env.MAX_PDF_MB, 500);
if (maxPdfMb < 500) {
  throw new Error('MAX_PDF_MB must be at least 500');
}

export const config = {
  projectRoot,
  dataDir: path.join(projectRoot, 'data'),
  backendAuthUrl: process.env.BACKEND_AUTH_URL || 'http://127.0.0.1:5000/api/auth/me',
  cloudinary: {
    cloudName: cloudinaryValue('CLOUDINARY_CLOUD_NAME'),
    apiKey: cloudinaryValue('CLOUDINARY_API_KEY'),
    apiSecret: cloudinaryValue('CLOUDINARY_API_SECRET')
  },
  clientBuildDir: path.join(projectRoot, 'client', 'dist'),
  port: Number(process.env.PORT || 4174),
  ollamaBaseUrl: ollamaUrl.origin,
  chatModel: process.env.MODEL_EN || process.env.OLLAMA_CHAT_MODEL || 'qwen3:4b',
  languageModels: {
    en: process.env.OMI_MODEL_EN || process.env.MODEL_EN || process.env.OLLAMA_CHAT_MODEL || 'gemma3:4b',
    te: process.env.OMI_MODEL_TE || process.env.OMI_TELUGU_MODEL || process.env.MODEL_TE || 'gemma3:4b',
    hi: process.env.OMI_MODEL_HI || process.env.MODEL_HI || 'gemma3:4b'
  },
  interviewerModel: process.env.INTERVIEWER_MODEL || process.env.OLLAMA_CHAT_MODEL || 'qwen3:4b',
  interviewerFallbackModel: process.env.INTERVIEWER_FALLBACK_MODEL || 'qwen2.5:3b',
  embeddingModel: process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text',
  maxPdfMb,
  maxPdfPages: positiveInteger(process.env.MAX_PDF_PAGES, 2000),
  maxSpeechSegmentMb: positiveInteger(process.env.MAX_SPEECH_SEGMENT_MB, 100),
  whisperExecutable: path.resolve(projectRoot, process.env.WHISPER_EXECUTABLE || 'runtime/whisper/whisper-cli.exe'),
  whisperModel: path.resolve(projectRoot, process.env.WHISPER_MODEL || 'runtime/models/ggml-base.bin'),
  // Optional larger Whisper model used only for Telugu and Hindi microphone input.
  whisperTeluguHindiModel: process.env.WHISPER_TELUGU_HINDI_MODEL?.trim()
    ? path.resolve(projectRoot, process.env.WHISPER_TELUGU_HINDI_MODEL.trim())
    : '',
  piperExecutable: path.resolve(projectRoot, process.env.PIPER_EXECUTABLE || 'runtime/piper-venv/Scripts/piper.exe'),
  piperPython: path.resolve(projectRoot, process.env.PIPER_PYTHON || 'runtime/piper-venv/Scripts/python.exe'),
  piperVoiceModel: path.resolve(projectRoot, process.env.PIPER_VOICE || process.env.PIPER_VOICE_MODEL || 'runtime/voices/en_US-ryan-medium.onnx'),
  piperVoiceConfig: path.resolve(projectRoot, process.env.PIPER_VOICE_CONFIG || 'runtime/voices/en_US-ryan-medium.onnx.json'),
  rhubarbExecutable: path.resolve(projectRoot, process.env.RHUBARB_PATH || 'runtime/rhubarb/rhubarb.exe'),
  lipSyncAudioDir: path.join(projectRoot, 'data', 'lip-sync-audio'),
  piperVoices: {
    en: {
      model: path.resolve(projectRoot, process.env.PIPER_VOICE_MODEL || 'runtime/voices/en_US-ryan-medium.onnx'),
      config: path.resolve(projectRoot, process.env.PIPER_VOICE_CONFIG || 'runtime/voices/en_US-ryan-medium.onnx.json')
    },
    te: {
      model: path.resolve(projectRoot, process.env.PIPER_TELUGU_VOICE_MODEL || 'runtime/voices/te_IN-venkatesh-medium.onnx'),
      config: path.resolve(projectRoot, process.env.PIPER_TELUGU_VOICE_CONFIG || 'runtime/voices/te_IN-venkatesh-medium.onnx.json')
    },
    hi: {
      model: path.resolve(projectRoot, process.env.PIPER_HINDI_VOICE_MODEL || 'runtime/voices/hi_IN-rohan-medium.onnx'),
      config: path.resolve(projectRoot, process.env.PIPER_HINDI_VOICE_CONFIG || 'runtime/voices/hi_IN-rohan-medium.onnx.json')
    }
  }
};
