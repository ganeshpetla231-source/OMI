import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppError } from './errors.js';
import { config } from './env.js';

function runCommand(executable, args, { input = '', timeoutMs, errorCode, label, env }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, args, {
        cwd: config.projectRoot,
        windowsHide: true,
        ...(env ? { env: { ...process.env, ...env } } : {}),
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      reject(new AppError(503, errorCode, `Could not start local ${label}: ${error.message}`));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
      finish(new AppError(504, 'SPEECH_PROCESS_TIMEOUT', `Local ${label} took too long. Try a shorter voice segment.`));
    }, timeoutMs);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      if (stdout.length < 1024 * 1024) stdout += data.slice(0, 1024 * 1024 - stdout.length);
    });
    child.stderr.on('data', (data) => {
      if (stderr.length < 16 * 1024) stderr += data.slice(0, 16 * 1024 - stderr.length);
    });
    child.once('error', (error) => {
      finish(new AppError(503, errorCode, `Could not start local ${label}: ${error.message}`));
    });
    child.once('close', (code) => {
      if (code !== 0) {
        const detail = stderr.trim().slice(-1200);
        finish(new AppError(502, errorCode, `Local ${label} failed${detail ? `: ${detail}` : ` with exit code ${code}`}`));
        return;
      }
      finish(null, { stdout, stderr });
    });
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') {
        finish(new AppError(502, errorCode, `Could not send input to local ${label}: ${error.message}`));
      }
    });
    child.stdin.end(input, 'utf8');
  });
}

async function requireAsset(filePath, label, errorCode) {
  try {
    await fs.access(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new AppError(503, errorCode, `The configured local ${label} is missing: ${filePath}`);
    }
    throw error;
  }
}

function whisperLanguage(value) {
  if (value === undefined || value === null) return 'auto';
  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_SPEECH_LANGUAGE', 'Choose a supported language code or auto-detect.');
  }
  const language = value.trim().toLowerCase();
  if (!language || language === 'auto') return 'auto';
  const languageNames = { english: 'en', hindi: 'hi', telugu: 'te' };
  if (languageNames[language]) return languageNames[language];
  const match = language.match(/^([a-z]{2,3})(?:-[a-z]{2,8})?$/u);
  if (match) return match[1];
  throw new AppError(400, 'INVALID_SPEECH_LANGUAGE', 'Choose a supported language code or auto-detect.');
}

function whisperPrompt(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_SPEECH_PROMPT', 'The transcription context must be text.');
  }
  return value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 500);
}

export function createSpeechService({
  whisperExecutable = config.whisperExecutable,
  whisperModel = config.whisperModel,
  piperExecutable = config.piperExecutable,
  piperVoiceModel = config.piperVoiceModel,
  piperVoiceConfig = config.piperVoiceConfig,
  piperVoices = config.piperVoices
} = {}) {
  const voices = {
    ...piperVoices,
    en: { model: piperVoiceModel, config: piperVoiceConfig }
  };
  async function voiceCapabilities() {
    return Object.fromEntries(await Promise.all(Object.entries(voices).map(async ([language, voice]) => {
      const available = await Promise.all([voice.model, voice.config].map(async (filePath) => {
        try {
          await fs.access(filePath);
          return true;
        } catch (error) {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
      }));
      return [language, available.every(Boolean)];
    })));
  }

  return {
    async capabilities() {
      const available = async (filePath) => {
        try {
          await fs.access(filePath);
          return true;
        } catch (error) {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
      };
      const [whisperBinary, whisperModelFile, piperBinary, availableVoices] = await Promise.all([
        available(whisperExecutable),
        available(whisperModel),
        available(piperExecutable),
        voiceCapabilities()
      ]);
      return {
        transcription: whisperBinary && whisperModelFile,
        synthesis: piperBinary && availableVoices.en,
        voices: Object.fromEntries(Object.entries(availableVoices)
          .map(([language, voiceAvailable]) => [language, piperBinary && voiceAvailable]))
      };
    },

    async transcribe(audioPath, { language = 'auto', prompt = '' } = {}) {
      await Promise.all([
        requireAsset(whisperExecutable, 'Whisper executable', 'WHISPER_NOT_INSTALLED'),
        requireAsset(whisperModel, 'Whisper speech model', 'WHISPER_MODEL_MISSING'),
        requireAsset(audioPath, 'recorded audio', 'AUDIO_FILE_MISSING')
      ]);
      const args = [
        '--model', whisperModel,
        '--file', audioPath,
        '--language', whisperLanguage(language),
        '--no-timestamps',
        '--no-prints',
        '--threads', '4',
        '--no-gpu'
      ];
      const initialPrompt = whisperPrompt(prompt);
      if (initialPrompt) args.push('--prompt', initialPrompt);
      const { stdout } = await runCommand(whisperExecutable, args, {
        timeoutMs: 7200000,
        errorCode: 'TRANSCRIPTION_FAILED',
        label: 'Whisper transcription'
      });
      const transcript = stdout.trim().replace(/\r\n/gu, '\n').replace(/\n{3,}/gu, '\n\n');
      if (!transcript) {
        throw new AppError(422, 'NO_SPEECH_DETECTED', 'No speech was recognized. Try recording again or type your answer.');
      }
      return transcript;
    },

    async synthesize(text, { language = 'en' } = {}) {
      const languageCode = whisperLanguage(language);
      if (!['en', 'te', 'hi'].includes(languageCode)) {
        throw new AppError(400, 'UNSUPPORTED_SPEECH_LANGUAGE', 'Choose English, Telugu, or Hindi for speech output.');
      }
      const voice = voices[languageCode];
      await Promise.all([
        requireAsset(piperExecutable, 'Piper executable', 'PIPER_NOT_INSTALLED'),
        requireAsset(voice.model, `${languageCode} Piper voice model`, 'PIPER_VOICE_MISSING'),
        requireAsset(voice.config, `${languageCode} Piper voice configuration`, 'PIPER_VOICE_CONFIG_MISSING')
      ]);
      const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-piper-'));
      const outputPath = path.join(outputDirectory, 'question.wav');
      try {
        await runCommand(piperExecutable, [
          '--model', voice.model,
          '--config', voice.config,
          '--output_file', outputPath
        ], {
          input: `${text}\n`,
          timeoutMs: 60000,
          errorCode: 'SYNTHESIS_FAILED',
          label: 'Piper speech synthesis',
          env: { PYTHONIOENCODING: 'utf-8' }
        });
        const audio = await fs.readFile(outputPath);
        if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') {
          throw new AppError(502, 'INVALID_SYNTHESIS_OUTPUT', 'Piper did not produce a valid WAV audio file.');
        }
        return audio;
      } finally {
        await fs.rm(outputDirectory, { recursive: true, force: true });
      }
    }
  };
}

export const speech = createSpeechService();
