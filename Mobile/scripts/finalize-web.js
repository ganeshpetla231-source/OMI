// Adds the Offline PDF Coach's public assets (OCR engine, language data, fonts) to the app build.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(mobileRoot, '..', 'project', 'client', 'public');
const target = path.join(mobileRoot, 'dist');

if (!fs.existsSync(path.join(target, 'index.html'))) throw new Error('Run the Vite build first.');
fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: false });
for (const required of ['assets/ocr/worker.min.js', 'assets/tessdata/eng.traineddata.gz', 'coach/index.html', 'background-sync.html']) {
  if (!fs.existsSync(path.join(target, required))) throw new Error(`Missing from the app build: ${required}`);
}
console.log('[finalize-web] App build is complete:', target);
