import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { AppError } from './errors.js';
import { config } from './env.js';

function runCommand(executable, args, {
  input = '',
  timeoutMs,
  errorCode,
  label,
  env,
  signal,
  waitForCloseOnAbort = false
}) {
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
    let abortError = null;
    const abort = () => {
      const error = new Error(`Local ${label} was cancelled.`);
      error.name = 'AbortError';
      child.kill();
      if (waitForCloseOnAbort) {
        abortError = error;
        return;
      }
      finish(error);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new AppError(504, 'SPEECH_PROCESS_TIMEOUT', `Local ${label} took too long. Try a shorter voice segment.`));
    }, timeoutMs);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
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
      finish(abortError || new AppError(503, errorCode, `Could not start local ${label}: ${error.message}`));
    });
    child.once('close', (code) => {
      if (abortError) {
        finish(abortError);
        return;
      }
      if (code !== 0) {
        const detail = stderr.trim().slice(-1200);
        finish(new AppError(502, errorCode, `Local ${label} failed${detail ? `: ${detail}` : ` with exit code ${code}`}`));
        return;
      }
      finish(null, { stdout, stderr });
    });
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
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

function validMouthCues(value) {
  return Array.isArray(value)
    ? value.filter((cue) => Number.isFinite(cue?.start)
      && Number.isFinite(cue?.end)
      && cue.end > cue.start
      && typeof cue.value === 'string'
      && /^[A-HX]$/u.test(cue.value))
      .map(({ start, end, value }) => ({ start, end, value }))
    : [];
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

// When Whisper cannot decode Telugu or Hindi audio it may repeat one syllable or write the other
// script. Such text must not reach the chat model.
const INDIC_SCRIPTS = { te: /[ఀ-౿]/gu, hi: /[ऀ-ॿ]/gu };

function garbledIndicTranscript(text, languageCode) {
  if (languageCode !== 'te' && languageCode !== 'hi') return false;
  if (/(.{1,8}?)\1{7,}/u.test(text.replace(/\s+/gu, ''))) return true;
  const other = languageCode === 'te' ? 'hi' : 'te';
  const ownLetters = (text.match(INDIC_SCRIPTS[languageCode]) || []).length;
  const otherLetters = (text.match(INDIC_SCRIPTS[other]) || []).length;
  return otherLetters > ownLetters;
}

function whisperPrompt(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_SPEECH_PROMPT', 'The transcription context must be text.');
  }
  return value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 500);
}

async function statIfPresent(filePath) {
  try {
    return await fs.stat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function createSpeechService({
  whisperExecutable = config.whisperExecutable,
  whisperModel = config.whisperModel,
  whisperTeluguHindiModel = config.whisperTeluguHindiModel,
  piperExecutable = config.piperExecutable,
  piperPython = config.piperPython,
  piperVoiceModel = config.piperVoiceModel,
  piperVoiceConfig = config.piperVoiceConfig,
  piperVoices = config.piperVoices,
  rhubarbExecutable = config.rhubarbExecutable,
  lipSyncAudioDir = config.lipSyncAudioDir,
  lipSyncRetentionMs = 60 * 60 * 1000,
  // "piper" (default) takes mouth cues from Piper's own phoneme timings, which works the same
  // for English, Telugu and Hindi and costs no extra process. "rhubarb" restores the old
  // Rhubarb pass for English-only setups that prefer it.
  lipSyncEngine = (process.env.LIP_SYNC_ENGINE || 'piper').trim().toLowerCase()
} = {}) {
  const voices = {
    ...piperVoices,
    en: { model: piperVoiceModel, config: piperVoiceConfig }
  };
  const lipSyncFiles = new Map();
  const piperWorkers = new Map();
  const piperWorkerScript = path.join(config.projectRoot, 'scripts', 'piper-worker.py');

  function failPiperWorker(worker, error) {
    if (worker.closed) return;
    worker.closed = true;
    clearTimeout(worker.readyTimer);
    if (piperWorkers.get(worker.language) === worker) piperWorkers.delete(worker.language);
    if (!worker.readySettled) {
      worker.readySettled = true;
      worker.rejectReady(error);
    }
    if (worker.activeJob) worker.activeJob.reject(error);
    for (const job of worker.queue) job.reject(error);
    worker.activeJob = null;
    worker.queue.length = 0;
    if (!worker.intentionalClose) worker.child?.kill();
  }

  function pumpPiperWorker(worker) {
    if (worker.closed || !worker.readySettled || worker.activeJob) return;
    while (worker.queue.length) {
      const job = worker.queue.shift();
      if (job.cancelled) continue;
      worker.activeJob = job;
      worker.child.stdin.write(`${JSON.stringify({ id: job.id, text: job.text })}\n`, (error) => {
        if (error) {
          failPiperWorker(worker, new AppError(502, 'SYNTHESIS_FAILED', `Could not send text to the ${worker.language} Piper worker: ${error.message}`));
        }
      });
      return;
    }
  }

  function handlePiperWorkerMessage(worker, message) {
    if (worker.closed) return;
    if (message.ready === true) {
      worker.readySettled = true;
      clearTimeout(worker.readyTimer);
      worker.resolveReady(worker);
      console.info(`[speech] Piper worker ready for ${worker.language} (lip sync from ${message.lipSync || 'audio levels'}).`);
      pumpPiperWorker(worker);
      return;
    }
    if (message.ready === false) {
      failPiperWorker(worker, new AppError(502, 'SYNTHESIS_FAILED', `Piper worker could not load the ${worker.language} voice: ${message.error || 'unknown error'}`));
      return;
    }
    const job = worker.activeJob;
    if (!job || job.id !== message.id) return;
    worker.activeJob = null;
    if (!job.settled) {
      if (typeof message.error === 'string') {
        job.reject(new AppError(502, 'SYNTHESIS_FAILED', `Piper speech synthesis failed: ${message.error}`));
      } else if (typeof message.audio !== 'string') {
        job.reject(new AppError(502, 'INVALID_SYNTHESIS_OUTPUT', 'Piper worker returned an invalid audio response.'));
      } else {
        job.resolve({
          wav: Buffer.from(message.audio, 'base64'),
          mouthCues: validMouthCues(message.mouthCues),
          lipSync: typeof message.lipSync === 'string' ? message.lipSync : null
        });
      }
    }
    pumpPiperWorker(worker);
  }

  async function startPiperWorker(language) {
    const existing = piperWorkers.get(language);
    if (existing) return existing.ready;

    const voice = voices[language];
    let resolveReady;
    let rejectReady;
    const worker = {
      language,
      child: null,
      queue: [],
      activeJob: null,
      readySettled: false,
      closed: false,
      intentionalClose: false,
      readyTimer: null,
      resolveReady: null,
      rejectReady: null,
      ready: null
    };
    worker.ready = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    worker.resolveReady = resolveReady;
    worker.rejectReady = rejectReady;
    piperWorkers.set(language, worker);

    try {
      await Promise.all([
        requireAsset(piperPython, 'Piper Python interpreter', 'PIPER_NOT_INSTALLED'),
        requireAsset(piperWorkerScript, 'Piper worker script', 'PIPER_NOT_INSTALLED'),
        requireAsset(voice.model, `${language} Piper voice model`, 'PIPER_VOICE_MISSING'),
        requireAsset(voice.config, `${language} Piper voice configuration`, 'PIPER_VOICE_CONFIG_MISSING')
      ]);
      worker.child = spawn(piperPython, [
        '-u',
        piperWorkerScript,
        voice.model,
        voice.config,
        language
      ], {
        cwd: config.projectRoot,
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      const workerError = error instanceof AppError
        ? error
        : new AppError(503, 'PIPER_NOT_INSTALLED', `Could not start the ${language} Piper worker: ${error.message}`);
      failPiperWorker(worker, workerError);
      return worker.ready;
    }

    const decoder = new StringDecoder('utf8');
    let output = '';
    let stderr = '';
    const consumeLines = (chunk) => {
      output += chunk;
      const lines = output.split('\n');
      output = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          handlePiperWorkerMessage(worker, JSON.parse(line));
        } catch (error) {
          failPiperWorker(worker, new AppError(502, 'SYNTHESIS_FAILED', `The ${language} Piper worker returned invalid output: ${error.message}`));
          return;
        }
      }
    };
    worker.child.stdout.on('data', (chunk) => consumeLines(decoder.write(chunk)));
    worker.child.stdout.on('end', () => {
      consumeLines(decoder.end());
      if (output.trim() && !worker.closed) {
        try {
          handlePiperWorkerMessage(worker, JSON.parse(output));
        } catch (error) {
          failPiperWorker(worker, new AppError(502, 'SYNTHESIS_FAILED', `The ${language} Piper worker returned invalid output: ${error.message}`));
        }
      }
    });
    worker.child.stderr.setEncoding('utf8');
    worker.child.stderr.on('data', (chunk) => {
      if (stderr.length < 16 * 1024) stderr += chunk.slice(0, 16 * 1024 - stderr.length);
    });
    worker.child.once('error', (error) => {
      failPiperWorker(worker, new AppError(503, 'PIPER_NOT_INSTALLED', `Could not start the ${language} Piper worker: ${error.message}`));
    });
    worker.child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') {
        failPiperWorker(worker, new AppError(502, 'SYNTHESIS_FAILED', `Could not send text to the ${language} Piper worker: ${error.message}`));
      }
    });
    worker.child.once('close', (code) => {
      if (!worker.intentionalClose) {
        const detail = stderr.trim().slice(-800);
        failPiperWorker(worker, new AppError(502, 'SYNTHESIS_FAILED', `The ${language} Piper worker exited${detail ? `: ${detail}` : ` with code ${code}`}`));
      } else {
        worker.closed = true;
      }
    });
    worker.readyTimer = setTimeout(() => {
      failPiperWorker(worker, new AppError(504, 'SPEECH_PROCESS_TIMEOUT', `The ${language} Piper worker did not finish loading its voice.`));
    }, 60000);
    return worker.ready;
  }

  async function synthesizeWithPiperWorker(language, text, signal) {
    const worker = await startPiperWorker(language);
    if (signal?.aborted) {
      const error = new Error('Local Piper synthesis was cancelled.');
      error.name = 'AbortError';
      throw error;
    }
    if (worker.closed || !worker.child?.stdin.writable) {
      throw new AppError(502, 'SYNTHESIS_FAILED', `The ${language} Piper worker is not available.`);
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const job = {
        id,
        text,
        signal,
        timer: null,
        abort: null,
        cancelled: false,
        settled: false,
        resolve: null,
        reject: null
      };
      const finish = (error, audio) => {
        if (job.settled) return;
        job.settled = true;
        clearTimeout(job.timer);
        signal?.removeEventListener('abort', job.abort);
        if (error) reject(error);
        else resolve(audio);
      };
      job.resolve = (audio) => finish(null, audio);
      job.reject = (error) => finish(error);
      job.abort = () => {
        const error = new Error('Local Piper synthesis was cancelled.');
        error.name = 'AbortError';
        job.cancelled = true;
        const queuedIndex = worker.queue.indexOf(job);
        if (queuedIndex >= 0) worker.queue.splice(queuedIndex, 1);
        finish(error);
      };
      job.timer = setTimeout(() => {
        const error = new AppError(504, 'SPEECH_PROCESS_TIMEOUT', 'Local Piper speech synthesis took too long.');
        if (worker.activeJob === job) {
          finish(error);
          failPiperWorker(worker, error);
          return;
        }
        const queuedIndex = worker.queue.indexOf(job);
        if (queuedIndex >= 0) worker.queue.splice(queuedIndex, 1);
        finish(error);
      }, 60000);
      if (signal?.aborted) {
        job.abort();
        return;
      }
      signal?.addEventListener('abort', job.abort, { once: true });
      worker.queue.push(job);
      pumpPiperWorker(worker);
    });
  }

  async function cleanupLipSyncFiles() {
    await fs.mkdir(lipSyncAudioDir, { recursive: true });
    const now = Date.now();
    for (const entry of await fs.readdir(lipSyncAudioDir, { withFileTypes: true })) {
      const entryPath = path.join(lipSyncAudioDir, entry.name);
      if (entry.isDirectory() && entry.name.startsWith('.working-')) {
        const info = await statIfPresent(entryPath);
        if (!info) continue;
        if (now - info.mtimeMs > lipSyncRetentionMs) {
          await fs.rm(entryPath, { recursive: true, force: true });
        }
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.wav')) continue;
      const info = await statIfPresent(entryPath);
      if (!info) continue;
      if (now - info.mtimeMs > lipSyncRetentionMs) {
        await fs.unlink(entryPath);
        lipSyncFiles.delete(entry.name);
      }
    }
  }

  async function warmup() {
    const availableVoices = await voiceCapabilities();
    for (const [language, available] of Object.entries(availableVoices)) {
      if (available) await startPiperWorker(language);
    }
    return availableVoices;
  }

  async function close() {
    const workers = [...piperWorkers.values()];
    piperWorkers.clear();
    await Promise.all(workers.map((worker) => new Promise((resolve) => {
      if (!worker.child || worker.child.exitCode !== null) {
        worker.closed = true;
        resolve();
        return;
      }
      worker.intentionalClose = true;
      const timer = setTimeout(() => worker.child.kill(), 3000);
      worker.child.once('close', () => {
        clearTimeout(timer);
        worker.closed = true;
        resolve();
      });
      worker.child.stdin.end();
    })));
  }

  const cleanupTimer = setInterval(() => {
    void cleanupLipSyncFiles().catch((error) => {
      console.error(`[lip-sync-cleanup] ${error.message}`);
    });
  }, 15 * 60 * 1000);
  cleanupTimer.unref?.();
  void cleanupLipSyncFiles().catch((error) => {
    console.error(`[lip-sync-cleanup] ${error.message}`);
  });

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
    warmup,
    close,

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
      const languageCode = whisperLanguage(language);
      // ggml-base mishears Telugu and Hindi; when a larger model is configured it is used for those
      // two languages only, so English keeps the same model and speed.
      const useTeluguHindiModel = Boolean(whisperTeluguHindiModel) && (languageCode === 'te' || languageCode === 'hi');
      const model = useTeluguHindiModel ? whisperTeluguHindiModel : whisperModel;
      // The large model's encoder is CPU-bound, so it gets one thread per physical core (about half
      // the logical CPUs), between 4 and 8. English and the base model keep 4 threads.
      const logicalCpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
      const threads = useTeluguHindiModel ? Math.min(8, Math.max(4, Math.floor(logicalCpus / 2))) : 4;
      await Promise.all([
        requireAsset(whisperExecutable, 'Whisper executable', 'WHISPER_NOT_INSTALLED'),
        requireAsset(model, 'Whisper speech model', 'WHISPER_MODEL_MISSING'),
        requireAsset(audioPath, 'recorded audio', 'AUDIO_FILE_MISSING')
      ]);
      const args = [
        '--model', model,
        '--file', audioPath,
        '--language', languageCode,
        '--no-timestamps',
        '--no-prints',
        '--threads', String(threads),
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
      if (garbledIndicTranscript(transcript, languageCode)) {
        throw new AppError(422, 'SPEECH_NOT_RECOGNIZED', 'Your voice was not recognized clearly. Please speak again, a little closer to the microphone.');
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
    },

    async synthesizeWithLipSync(text, {
      language = 'en',
      ownerId,
      signal,
      timingRequestId,
      sentenceNumber
    } = {}) {
      const languageCode = whisperLanguage(language);
      if (!['en', 'te', 'hi'].includes(languageCode)) {
        throw new AppError(400, 'UNSUPPORTED_SPEECH_LANGUAGE', 'Choose English, Telugu, or Hindi for speech output.');
      }
      const voice = voices[languageCode];
      await Promise.all([
        requireAsset(voice.model, `${languageCode} Piper voice model`, 'PIPER_VOICE_MISSING'),
        requireAsset(voice.config, `${languageCode} Piper voice configuration`, 'PIPER_VOICE_CONFIG_MISSING')
      ]);

      const id = randomUUID();
      await fs.mkdir(lipSyncAudioDir, { recursive: true });
      if (lipSyncEngine !== 'rhubarb') {
        const filename = `${id}.wav`;
        const piperStarted = performance.now();
        if (timingRequestId) {
          console.info(`[ask-omi-timing] request=${timingRequestId} Piper synthesis started sentence=${sentenceNumber}`);
        }
        const { wav, mouthCues, lipSync } = await synthesizeWithPiperWorker(languageCode, text.trim(), signal);
        if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
          throw new AppError(502, 'INVALID_SYNTHESIS_OUTPUT', 'Piper did not produce a valid WAV audio file.');
        }
        await fs.writeFile(path.join(lipSyncAudioDir, filename), wav);
        if (timingRequestId) {
          console.info(`[ask-omi-timing] request=${timingRequestId} Piper done sentence=${sentenceNumber} duration=${Math.round(performance.now() - piperStarted)}ms lipSync=${lipSync || 'audio-levels'} cues=${mouthCues.length}`);
        }
        lipSyncFiles.set(filename, { ownerId, createdAt: Date.now() });
        return { audioUrl: `/api/interviewer/audio/${filename}`, mouthCues };
      }
      const workingDirectory = await fs.mkdtemp(path.join(lipSyncAudioDir, '.working-'));
      const wavPath = path.join(workingDirectory, 'speech.wav');
      const dialogPath = path.join(workingDirectory, 'dialog.txt');
      const cuesPath = path.join(workingDirectory, 'cues.json');
      const filename = `${id}.wav`;
      const audioPath = path.join(lipSyncAudioDir, filename);
      let deferWorkingCleanup = false;
      let rhubarbAbortListener = null;
      try {
        await fs.writeFile(dialogPath, text.trim(), 'utf8');
        const piperStarted = performance.now();
        if (timingRequestId) {
          console.info(`[ask-omi-timing] request=${timingRequestId} Piper synthesis started sentence=${sentenceNumber}`);
        }
        const { wav } = await synthesizeWithPiperWorker(languageCode, text.trim(), signal);
        await fs.writeFile(wavPath, wav);
        if (timingRequestId) {
          console.info(`[ask-omi-timing] request=${timingRequestId} Piper done sentence=${sentenceNumber} duration=${Math.round(performance.now() - piperStarted)}ms`);
        }
        const wavInfo = await fs.stat(wavPath);
        const wavHeader = await fs.open(wavPath, 'r');
        const wavMagic = Buffer.alloc(12);
        try {
          await wavHeader.read(wavMagic, 0, wavMagic.length, 0);
        } finally {
          await wavHeader.close();
        }
        if (wavInfo.size < 44 || wavMagic.toString('ascii', 0, 4) !== 'RIFF'
          || wavMagic.toString('ascii', 8, 12) !== 'WAVE') {
          throw new AppError(502, 'INVALID_SYNTHESIS_OUTPUT', 'Piper did not produce a valid WAV audio file.');
        }

        const rhubarbStarted = performance.now();
        const rhubarbController = new AbortController();
        rhubarbAbortListener = () => rhubarbController.abort();
        if (signal?.aborted) rhubarbController.abort();
        else signal?.addEventListener('abort', rhubarbAbortListener, { once: true });
        const runRhubarb = async () => {
          try {
            const args = [
              '-f', 'json',
              '-d', dialogPath,
              '--extendedShapes', 'GHX',
              '-o', cuesPath
            ];
            if (languageCode !== 'en') args.push('--recognizer', 'phonetic');
            args.push(wavPath);
            await runCommand(rhubarbExecutable, args, {
              timeoutMs: 60000,
              errorCode: 'LIP_SYNC_FAILED',
              label: 'Rhubarb lip sync',
              signal: rhubarbController.signal,
              waitForCloseOnAbort: true
            });
            if (timingRequestId) {
              console.info(`[ask-omi-timing] request=${timingRequestId} Rhubarb done sentence=${sentenceNumber} duration=${Math.round(performance.now() - rhubarbStarted)}ms`);
            }
            const result = JSON.parse(await fs.readFile(cuesPath, 'utf8'));
            const mouthCues = validMouthCues(result.mouthCues);
            if (!mouthCues.length) {
              console.warn('[lip-sync] Rhubarb returned no valid mouth cues; the client will use audio levels.');
            }
            return mouthCues;
          } catch (error) {
            if (error.name === 'AbortError') return [];
            console.warn(`[lip-sync] Rhubarb failed; using audio-level animation: ${error.message}`);
            return [];
          }
        };
        const rhubarbPromise = runRhubarb();
        let rhubarbTimer;
        const rhubarbResult = await Promise.race([
          rhubarbPromise.then((mouthCues) => ({ completed: true, mouthCues })),
          new Promise((resolve) => {
            rhubarbTimer = setTimeout(() => resolve({ completed: false, mouthCues: [] }), 1500);
          })
        ]);
        clearTimeout(rhubarbTimer);

        await fs.mkdir(lipSyncAudioDir, { recursive: true });
        if (rhubarbResult.completed) {
          await fs.rename(wavPath, audioPath);
        } else {
          rhubarbController.abort();
          await fs.copyFile(wavPath, audioPath);
          deferWorkingCleanup = true;
          if (timingRequestId) {
            console.info(`[ask-omi-timing] request=${timingRequestId} Rhubarb exceeded 1500ms; starting sentence=${sentenceNumber} with audio-level mouth animation`);
          }
          void rhubarbPromise.then(
            () => fs.rm(workingDirectory, { recursive: true, force: true }),
            (error) => {
              console.warn(`[lip-sync-cleanup] ${error.message}`);
              return fs.rm(workingDirectory, { recursive: true, force: true });
            }
          ).catch((error) => {
            console.warn(`[lip-sync-cleanup] ${error.message}`);
          });
        }
        lipSyncFiles.set(filename, { ownerId, createdAt: Date.now() });
        return {
          audioUrl: `/api/interviewer/audio/${filename}`,
          mouthCues: rhubarbResult.mouthCues
        };
      } finally {
        if (rhubarbAbortListener) signal?.removeEventListener('abort', rhubarbAbortListener);
        if (!deferWorkingCleanup) await fs.rm(workingDirectory, { recursive: true, force: true });
      }
    },

    getLipSyncAudio(filename, ownerId) {
      if (!/^[\da-f-]{36}\.wav$/iu.test(filename)) return null;
      const file = lipSyncFiles.get(filename);
      if (!file || file.ownerId !== ownerId || Date.now() - file.createdAt > lipSyncRetentionMs) return null;
      return path.join(lipSyncAudioDir, filename);
    }
  };
}

export const speech = createSpeechService();
