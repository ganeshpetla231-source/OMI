import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicRoot = path.join(root, 'client', 'public', 'assets');
const tesseractRoot = path.resolve(path.dirname(require.resolve('tesseract.js')), '..');
const workerSource = path.join(tesseractRoot, 'dist', 'worker.min.js');
const coreEntry = require.resolve('tesseract.js-core');
const coreRoot = path.dirname(coreEntry);
const languageRoot = path.dirname(require.resolve('@tesseract.js-data/eng'));

function findLanguageData(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isFile() && entry.name === 'eng.traineddata.gz') return entryPath;
    if (entry.isDirectory()) {
      const found = findLanguageData(entryPath);
      if (found) return found;
    }
  }
  return null;
}

const languageFile = findLanguageData(languageRoot);

if (!fs.existsSync(workerSource)) {
  throw new Error(`Tesseract worker file was not found: ${workerSource}`);
}
if (!languageFile) {
  throw new Error(`English Tesseract data was not found under: ${languageRoot}`);
}

const ocrRoot = path.join(publicRoot, 'ocr');
const languageOutput = path.join(publicRoot, 'tessdata');
fs.mkdirSync(ocrRoot, { recursive: true });
fs.mkdirSync(languageOutput, { recursive: true });

for (const name of fs.readdirSync(coreRoot)) {
  if (name.startsWith('tesseract-core-')) {
    fs.copyFileSync(path.join(coreRoot, name), path.join(ocrRoot, name));
  }
}
fs.copyFileSync(workerSource, path.join(ocrRoot, 'worker.min.js'));
fs.copyFileSync(languageFile, path.join(languageOutput, 'eng.traineddata.gz'));

console.log('Copied local Tesseract worker, WASM core, and English language data.');
