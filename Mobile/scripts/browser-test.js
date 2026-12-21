// End-to-end check of the OMI mobile web layer in desktop Chromium. The on-device runtime runs exactly as
// in the APK, except that the model bridge forwards to this computer's Ollama (there is no phone NPU
// here). Verifies: app boot, local-service routing, the Ask Omi stream, PDF upload -> OCR/text -> index
// -> question answering, the embedded Offline PDF Coach, and that no request leaves the device.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(mobileRoot, '..');
const require = createRequire(path.join(repoRoot, 'Frontend', 'package.json'));
const { chromium } = require('playwright');
const PDFDocument = createRequire(path.join(repoRoot, 'Backend', 'package.json'))('pdfkit');
const port = 5181;
const origin = `http://127.0.0.1:${port}`;
const outputDir = path.join(mobileRoot, 'test-results');
fs.mkdirSync(outputDir, { recursive: true });

function makePdf() {
  return new Promise((resolve) => {
    const document = new PDFDocument();
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.fontSize(14).text('OMI Mobile Test Handbook', { underline: true });
    document.moveDown().fontSize(11).text('The secret project codename for the OMI offline release is BLUE HERON. '
      + 'The BLUE HERON release runs a language model on the phone so interviews work without internet. '
      + 'Recruiters value the STAR method: Situation, Task, Action, Result. '
      + 'React hooks such as useState and useEffect manage state and side effects in function components.');
    document.end();
  });
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const preview = spawn(process.execPath, [path.join(mobileRoot, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--config', 'vite.mobile.config.js', '--port', String(port), '--strictPort'], {
  cwd: mobileRoot,
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('vite preview did not start')), 30_000);
  preview.stdout.on('data', (data) => {
    if (String(data).includes(String(port))) {
      clearTimeout(timer);
      resolve();
    }
  });
  preview.on('exit', (code) => reject(new Error(`vite preview exited ${code}`)));
});

const browser = await chromium.launch({ executablePath: process.env.OMI_TEST_CHROME || 'C:/Users/YTC CHINTAPALLI/AppData/Local/ms-playwright/chromium-1194/chrome-win/chrome.exe' });
const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await context.newPage();
const external = [];
page.on('request', (request) => {
  const url = new URL(request.url());
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !url.protocol.startsWith('data') && !url.protocol.startsWith('blob')) external.push(request.url());
});
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(`console: ${message.text()}`);
});

try {
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__omiRuntime), null, { timeout: 20_000 });
  check('runtime installs before the app renders', true);
  await page.waitForSelector('#root *', { timeout: 30_000 });
  await page.screenshot({ path: path.join(outputDir, '01-home.png') });
  check('OMI web app renders inside the mobile shell', true);

  // Use guest mode, as a person without internet would on first launch.
  await page.evaluate(() => {
    localStorage.setItem('talkready_guest_mode', 'true');
    localStorage.setItem('talkready_guest_profile', JSON.stringify({ guestId: crypto.randomUUID(), createdAt: new Date().toISOString() }));
  });

  const models = await page.evaluate(async () => (await fetch('/coach-api/interviewer/models')).json());
  check('coach server answers /interviewer/models on device', models.models?.includes('omi-mobile'), JSON.stringify(models));

  const health = await page.evaluate(async () => (await fetch('/coach-api/health')).json());
  check('coach health reports the bundled chat and embedding models', health.chatModel?.available && health.embeddingModel?.available, JSON.stringify(health));

  const speechHealth = await page.evaluate(async () => (await fetch('/coach-api/speech/health')).json());
  check('speech capabilities endpoint responds (native speech is phone-only)', typeof speechHealth.transcription === 'boolean', JSON.stringify(speechHealth));

  const chat = await page.evaluate(async () => {
    const started = performance.now();
    const response = await fetch('/coach-api/interviewer/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Ask me one short interview question about React.', mode: 'interview', language: 'en', history: [], speechEnabled: false }),
    });
    const text = await response.text();
    return { status: response.status, type: response.headers.get('content-type'), text, ms: Math.round(performance.now() - started) };
  });
  const tokens = [...chat.text.matchAll(/event: token\ndata: (.*)/gu)].map((match) => JSON.parse(match[1]).text || '').join('');
  check('Ask Omi streams a reply through the on-device model bridge', chat.status === 200 && chat.text.includes('event: done') && tokens.length > 5, `${chat.ms} ms: ${tokens.slice(0, 160)}`);

  const pdf = await makePdf();
  const upload = await page.evaluate(async (bytes) => {
    const form = new FormData();
    form.append('pdf', new File([new Uint8Array(bytes)], 'handbook.pdf', { type: 'application/pdf' }));
    const response = await fetch('/coach-api/documents/upload', { method: 'POST', body: form });
    return { status: response.status, body: await response.json() };
  }, [...pdf]);
  check('PDF upload is stored on the device', upload.status === 202 && upload.body.id, JSON.stringify(upload.body));

  const processed = await page.evaluate(async (id) => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const document = await (await fetch(`/coach-api/documents/${id}/processing`)).json();
      if (document.status === 'ready' || document.status === 'failed') return document;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return { status: 'timeout' };
  }, upload.body.id);
  check('PDF text is extracted and indexed on the device', processed.status === 'ready' && processed.chunkCount > 0, JSON.stringify(processed));

  const answer = await page.evaluate(async (documentId) => {
    const response = await fetch('/coach-api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'What is the secret project codename?', documentId, language: 'en' }),
    });
    return { status: response.status, text: await response.text() };
  }, upload.body.id);
  const answerText = [...answer.text.matchAll(/event: token\ndata: (.*)/gu)].map((match) => JSON.parse(match[1]).text || '').join('');
  check('questions about the PDF are answered from its content', answer.status === 200 && /heron/iu.test(answerText), answerText.slice(0, 200));

  await page.goto(`${origin}/interview/offline-coach`, { waitUntil: 'domcontentloaded' });
  const frame = await (await page.waitForSelector('iframe', { timeout: 30_000 })).contentFrame();
  await frame.waitForSelector('#root *', { timeout: 30_000 });
  await page.waitForTimeout(2500);
  const coachDocuments = await frame.evaluate(async () => (await fetch('/api/documents')).json());
  check('embedded Offline PDF Coach reaches the same on-device library', Array.isArray(coachDocuments) && coachDocuments.some((item) => item.name === 'handbook.pdf'), JSON.stringify(coachDocuments).slice(0, 200));
  await page.screenshot({ path: path.join(outputDir, '02-offline-coach.png') });

  const coachUpload = await frame.evaluate(async () => {
    return new Promise((resolve) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/api/documents/upload');
      let progress = 0;
      request.upload.onprogress = () => { progress += 1; };
      request.onload = () => resolve({ status: request.status, progress, body: request.responseText });
      request.onerror = () => resolve({ status: -1, progress });
      const form = new FormData();
      form.append('pdf', new File(['%PDF-1.4\n%%EOF'], 'tiny.pdf', { type: 'application/pdf' }));
      request.send(form);
    });
  });
  check('coach frame XHR uploads (with progress events) reach the runtime', coachUpload.status === 202 && coachUpload.progress > 0, JSON.stringify(coachUpload).slice(0, 200));

  for (const route of ['/dashboard', '/practice', '/questions', '/resume', '/notes', '/interview/setup', '/reports', '/settings', '/profile', '/help']) {
    await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    const text = await page.evaluate(() => document.body.innerText.slice(0, 120).replace(/\s+/gu, ' '));
    check(`page ${route} renders`, text.length > 10 && !/something went wrong/iu.test(text), text);
  }
  await page.screenshot({ path: path.join(outputDir, '03-help.png') });

  const allowedCloud = 'omi-api.onrender.com';
  const unexpected = external.filter((url) => !url.includes(allowedCloud));
  check('no request leaves the device except optional cloud backup', unexpected.length === 0, unexpected.slice(0, 5).join(', '));
  const fatal = pageErrors.filter((message) => !/PDF processing failed for |omi-api\.onrender\.com|ERR_NAME_NOT_RESOLVED|ERR_INTERNET|Failed to load resource|ERR_CONNECTION|Network Error|Unable to reach the API|blocked by CORS policy|127\.0\.0\.1:5055/iu.test(message));
  check('no unexpected page errors', fatal.length === 0, fatal.slice(0, 5).join(' | '));
  if (fatal.length) fs.writeFileSync(path.join(outputDir, 'page-errors.txt'), fatal.join('\n'));
} catch (error) {
  check('browser test completed', false, error.stack);
} finally {
  await browser.close();
  preview.kill();
}

const failed = results.filter((result) => !result.ok);
fs.writeFileSync(path.join(outputDir, 'browser-test.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
