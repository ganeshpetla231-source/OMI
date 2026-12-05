import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppError } from './errors.js';
import { config } from './env.js';

function runCommand(executable, args, { input = '', timeoutMs, errorCode, label }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, args, {
        cwd: config.projectRoot,
        windowsHide: true,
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
    child.stdin.end(input);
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

export function createSpeechService({
  whisperExecutable = config.whisperExecutable,
  whisperModel = config.whisperModel,
  piperExecutable = config.piperExecutable,
  piperVoiceModel = config.piperVoiceModel,
  piperVoiceConfig = config.piperVoiceConfig
} = {}) {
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
      const [whisperBinary, whisperModelFile, piperBinary, voiceModel, voiceConfig] = await Promise.all([
        available(whisperExecutable),
        available(whisperModel),
        available(piperExecutable),
        available(piperVoiceModel),
        available(piperVoiceConfig)
      ]);
      return {
        transcription: whisperBinary && whisperModelFile,
        synthesis: piperBinary && voiceModel && voiceConfig
      };
    },

    async transcribe(audioPath) {
      await Promise.all([
        requireAsset(whisperExecutable, 'Whisper executable', 'WHISPER_NOT_INSTALLED'),
        requireAsset(whisperModel, 'Whisper speech model', 'WHISPER_MODEL_MISSING'),
        requireAsset(audioPath, 'recorded audio', 'AUDIO_FILE_MISSING')
      ]);
      const { stdout } = await runCommand(whisperExecutable, [
        '--model', whisperModel,
        '--file', audioPath,
        '--language', 'auto',
        '--no-timestamps',
        '--no-prints',
        '--threads', '4',
        '--no-gpu'
      ], {
        timeoutMs: 180000,
        errorCode: 'TRANSCRIPTION_FAILED',
        label: 'Whisper transcription'
      });
      const transcript = stdout.trim().replace(/\r\n/gu, '\n').replace(/\n{3,}/gu, '\n\n');
      if (!transcript) {
        throw new AppError(422, 'NO_SPEECH_DETECTED', 'No speech was recognized. Try recording again or type your answer.');
      }
      return transcript;
    },

    async synthesize(text) {
      await Promise.all([
        requireAsset(piperExecutable, 'Piper executable', 'PIPER_NOT_INSTALLED'),
        requireAsset(piperVoiceModel, 'Piper voice model', 'PIPER_VOICE_MISSING'),
        requireAsset(piperVoiceConfig, 'Piper voice configuration', 'PIPER_VOICE_CONFIG_MISSING')
      ]);
      const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-piper-'));
      const outputPath = path.join(outputDirectory, 'question.wav');
      try {
        await runCommand(piperExecutable, [
          '--model', piperVoiceModel,
          '--config', piperVoiceConfig,
          '--output_file', outputPath
        ], {
          input: `${text}\n`,
          timeoutMs: 60000,
          errorCode: 'SYNTHESIS_FAILED',
          label: 'Piper speech synthesis'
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
