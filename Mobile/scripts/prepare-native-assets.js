// Fetches and places everything the APK carries for offline use:
//   - llama.cpp source (pinned) for the on-device language model engine
//   - Qwen2.5 1.5B Instruct (Q4_K_M) chat model and nomic-embed-text v1.5 (Q4_K_M) embedding model
//   - sherpa-onnx 1.13.8 (Android libraries + Kotlin bindings), Whisper base (int8) speech recognition,
//     and Piper voices for English and Hindi (with espeak-ng data)
// Downloads are cached in native-deps/downloads, so this only needs internet the first time.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const deps = path.join(mobileRoot, 'native-deps');
const downloads = path.join(deps, 'downloads');
const extracted = path.join(deps, 'extracted');
const appMain = path.join(mobileRoot, 'android', 'app', 'src', 'main');
const assets = path.join(appMain, 'assets');

const LLAMA_TAG = 'b6800';
const SHERPA_VERSION = '1.13.8';
const ABIS = (process.env.OMI_ABIS || 'arm64-v8a,x86_64').split(',').map((item) => item.trim()).filter(Boolean);

const FILES = {
  chat: { name: 'qwen2.5-1.5b-instruct-q4_k_m.gguf', url: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf' },
  embed: { name: 'nomic-embed-text-v1.5.Q4_K_M.gguf', url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf' },
  sherpa: { name: `sherpa-onnx-v${SHERPA_VERSION}-android.tar.bz2`, url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_VERSION}/sherpa-onnx-v${SHERPA_VERSION}-android.tar.bz2` },
  whisper: { name: 'sherpa-onnx-whisper-base.tar.bz2', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-base.tar.bz2' },
  piperEn: { name: 'vits-piper-en_US-lessac-medium-int8.tar.bz2', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-lessac-medium-int8.tar.bz2' },
  piperHi: { name: 'vits-piper-hi_IN-priyamvada-medium-int8.tar.bz2', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-hi_IN-priyamvada-medium-int8.tar.bz2' },
};
const KOTLIN_BINDINGS = ['OfflineRecognizer.kt', 'OfflineStream.kt', 'FeatureConfig.kt', 'Tts.kt', 'HomophoneReplacerConfig.kt', 'QnnConfig.kt'];

function log(message) {
  console.log(`[native-assets] ${message}`);
}

async function download(url, target) {
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return target;
  log(`downloading ${url}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  const partial = `${target}.partial`;
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(partial));
  fs.renameSync(partial, target);
  return target;
}

function extract(archive, name) {
  const target = path.join(extracted, name);
  if (fs.existsSync(path.join(target, '.done'))) return target;
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  log(`extracting ${path.basename(archive)}`);
  // On Windows use the system bsdtar: GNU tar (from Git Bash) reads "C:\\..." as a remote host.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xjf', archive, '-C', target], { stdio: 'inherit' });
  fs.writeFileSync(path.join(target, '.done'), '');
  return target;
}

function copy(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size) return;
  fs.copyFileSync(source, target);
  log(`placed ${path.relative(mobileRoot, target)}`);
}

function ensureLlamaCpp() {
  const directory = path.join(deps, 'llama.cpp');
  if (fs.existsSync(path.join(directory, 'include', 'llama.h'))) return;
  log(`cloning llama.cpp ${LLAMA_TAG}`);
  execFileSync('git', ['clone', '--depth', '1', '--branch', LLAMA_TAG, 'https://github.com/ggml-org/llama.cpp.git', directory], { stdio: 'inherit' });
}

async function ensureKotlinBindings() {
  const target = path.join(appMain, 'java', 'com', 'k2fsa', 'sherpa', 'onnx');
  for (const file of KOTLIN_BINDINGS) {
    const cached = path.join(deps, 'sherpa-kotlin', file);
    await download(`https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${SHERPA_VERSION}/sherpa-onnx/kotlin-api/${file}`, cached);
    copy(cached, path.join(target, file));
  }
}

const archives = {};
for (const [key, file] of Object.entries(FILES)) archives[key] = await download(file.url, path.join(downloads, file.name));

ensureLlamaCpp();
await ensureKotlinBindings();

copy(archives.chat, path.join(assets, 'models', 'omi-chat.gguf'));
copy(archives.embed, path.join(assets, 'models', 'omi-embed.gguf'));

const sherpa = extract(archives.sherpa, `sherpa-onnx-${SHERPA_VERSION}`);
for (const abi of ABIS) {
  for (const library of ['libonnxruntime.so', 'libsherpa-onnx-jni.so']) {
    copy(path.join(sherpa, 'jniLibs', abi, library), path.join(appMain, 'jniLibs', abi, library));
  }
}
for (const stale of fs.existsSync(path.join(appMain, 'jniLibs')) ? fs.readdirSync(path.join(appMain, 'jniLibs')) : []) {
  if (!ABIS.includes(stale)) fs.rmSync(path.join(appMain, 'jniLibs', stale), { recursive: true, force: true });
}

const whisper = path.join(extract(archives.whisper, 'whisper-base'), 'sherpa-onnx-whisper-base');
for (const file of ['base-encoder.int8.onnx', 'base-decoder.int8.onnx', 'base-tokens.txt']) {
  copy(path.join(whisper, file), path.join(assets, 'speech', 'whisper', file));
}

const piperEn = path.join(extract(archives.piperEn, 'piper-en'), 'vits-piper-en_US-lessac-medium-int8');
const piperHi = path.join(extract(archives.piperHi, 'piper-hi'), 'vits-piper-hi_IN-priyamvada-medium-int8');
copy(path.join(piperEn, 'en_US-lessac-medium.onnx'), path.join(assets, 'speech', 'piper-en', 'model.onnx'));
copy(path.join(piperEn, 'tokens.txt'), path.join(assets, 'speech', 'piper-en', 'tokens.txt'));
copy(path.join(piperHi, 'hi_IN-priyamvada-medium.onnx'), path.join(assets, 'speech', 'piper-hi', 'model.onnx'));
copy(path.join(piperHi, 'tokens.txt'), path.join(assets, 'speech', 'piper-hi', 'tokens.txt'));
fs.cpSync(path.join(piperEn, 'espeak-ng-data'), path.join(assets, 'speech', 'espeak-ng-data'), { recursive: true, force: false, errorOnExist: false });

const manifest = {
  llamaCpp: LLAMA_TAG,
  sherpaOnnx: SHERPA_VERSION,
  chatModel: { file: 'models/omi-chat.gguf', source: FILES.chat.url, bytes: fs.statSync(archives.chat).size },
  embedModel: { file: 'models/omi-embed.gguf', source: FILES.embed.url, bytes: fs.statSync(archives.embed).size },
  speech: { whisper: 'whisper-base int8', voices: { en: 'en_US-lessac-medium', hi: 'hi_IN-priyamvada-medium', te: 'Android system voice' } },
  abis: ABIS,
};
fs.writeFileSync(path.join(assets, 'omi-native-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
log('native assets are ready');
