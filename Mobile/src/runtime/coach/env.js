// On-device configuration for the OMI coach server modules (replaces project/server/env.js).
// Every model name points at the model bundled inside the APK and served by the native runtime.
export const DEVICE_CHAT_MODEL = 'omi-mobile';
export const DEVICE_EMBED_MODEL = 'nomic-embed-text';

export const config = {
  projectRoot: '/omi/project',
  dataDir: '/omi/project/data',
  backendAuthUrl: '',
  cloudinary: { cloudName: '', apiKey: '', apiSecret: '' },
  clientBuildDir: '/omi/project/client/dist',
  port: 0,
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  chatModel: DEVICE_CHAT_MODEL,
  languageModels: { en: DEVICE_CHAT_MODEL, te: DEVICE_CHAT_MODEL, hi: DEVICE_CHAT_MODEL },
  interviewerModel: DEVICE_CHAT_MODEL,
  interviewerFallbackModel: DEVICE_CHAT_MODEL,
  embeddingModel: DEVICE_EMBED_MODEL,
  maxPdfMb: 500,
  maxPdfPages: 2000,
  maxSpeechSegmentMb: 100,
  whisperExecutable: '',
  whisperModel: '',
  whisperTeluguHindiModel: '',
  piperExecutable: '',
  piperPython: '',
  piperVoiceModel: '',
  piperVoiceConfig: '',
  rhubarbExecutable: '',
  lipSyncAudioDir: '/omi/project/data/lip-sync-audio',
  piperVoices: {},
};

// ai-interviewer.js resolves the question bank relative to projectRoot; the runtime seeds it here.
export const QUESTION_BANK_PATH = '/omi/Frontend/src/assets/seed/questions.bank.en.json';
