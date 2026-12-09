import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../server/env.js';

let failures = 0;
let warnings = 0;

function ready(message) {
  console.log(`[ready] ${message}`);
}

function missing(message, required = true) {
  console.log(`[${required ? 'missing' : 'warning'}] ${message}`);
  if (required) failures += 1;
  else warnings += 1;
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function installedModels() {
  const response = await fetch(`${config.ollamaBaseUrl}/api/tags`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}.`);
  const body = await response.json();
  return (body.models || []).map((model) => model.name);
}

function hasModel(models, model) {
  return models.some((name) => name === model || name === `${model}:latest`);
}

console.log('OMI offline setup check');
console.log(`Node.js ${process.version}`);
if (Number(process.versions.node.split('.')[0]) < 20) {
  missing('Node.js 20 or newer is required.');
} else {
  ready('Node.js version is supported.');
}

const projectDependencies = [
  ['express', path.join(config.projectRoot, 'node_modules', 'express')],
  ['dotenv', path.join(config.projectRoot, 'node_modules', 'dotenv')],
  ['OMI backend Express', path.join(config.projectRoot, '..', 'Backend', 'node_modules', 'express')],
  ['Frontend Vite', path.join(config.projectRoot, '..', 'Frontend', 'node_modules', 'vite')],
];
for (const [name, dependencyPath] of projectDependencies) {
  if (await fileExists(dependencyPath)) ready(`${name} dependency is installed.`);
  else missing(`${name} is missing; run npm --prefix project install.`);
}

if (await fileExists(path.join(config.projectRoot, '.env'))) {
  ready('project/.env exists.');
} else {
  console.log('[info] project/.env is absent; the documented local defaults will be used.');
}

let models = [];
try {
  models = await installedModels();
  ready(`Ollama is responding locally with ${models.length} installed model(s).`);
} catch (error) {
  missing(`Ollama is unavailable at ${config.ollamaBaseUrl}: ${error.message}`);
  console.log('       Start OMI with npm run dev; its startup check attempts to start the local Ollama service.');
}

if (models.length) {
  const primaryAvailable = hasModel(models, config.interviewerModel);
  const fallbackAvailable = hasModel(models, config.interviewerFallbackModel);
  if (primaryAvailable) ready(`AI Interviewer model ${config.interviewerModel} is installed.`);
  else if (fallbackAvailable) missing(`Configured model ${config.interviewerModel} is missing; the fallback model is available.`, false);
  else missing(`Neither ${config.interviewerModel} nor fallback ${config.interviewerFallbackModel} is installed.`);

  if (hasModel(models, config.embeddingModel)) ready(`PDF/question-bank embedding model ${config.embeddingModel} is installed.`);
  else missing(`Embedding model ${config.embeddingModel} is missing; run ollama pull ${config.embeddingModel}.`);

  if (fallbackAvailable) ready(`Slow-start fallback model ${config.interviewerFallbackModel} is installed.`);
  else missing(`Slow-start fallback model ${config.interviewerFallbackModel} is missing; run ollama pull ${config.interviewerFallbackModel}.`, false);
}

const speechAssets = [
  [config.whisperExecutable, 'Whisper executable (offline microphone transcription)'],
  [config.whisperModel, 'Whisper model (offline microphone transcription)'],
  [config.piperExecutable, 'Piper executable (offline speech output)'],
  ...Object.entries(config.piperVoices).flatMap(([language, voice]) => [
    [voice.model, `${language} Piper voice model`],
    [voice.config, `${language} Piper voice configuration`],
  ]),
  [path.join(config.projectRoot, '..', 'Frontend', 'public', 'assets', 'fonts', 'NotoSansTelugu.ttf'), 'Telugu font'],
  [path.join(config.projectRoot, '..', 'Frontend', 'public', 'assets', 'fonts', 'NotoSansDevanagari.ttf'), 'Hindi font'],
];
for (const [filePath, label] of speechAssets) {
  if (await fileExists(filePath)) ready(`${label} is present.`);
  else missing(`${label} is missing: ${filePath}`);
}

console.log(`\nOffline setup check finished: ${failures} required item(s) missing, ${warnings} warning(s).`);
if (failures) {
  console.log('Install/download missing assets while online, then rerun npm run setup:offline. Text-only chat still works without speech assets.');
  process.exitCode = 1;
} else {
  console.log('You can run npm run dev. The AI Interviewer, document retrieval, and local speech assets are ready for offline use.');
}
