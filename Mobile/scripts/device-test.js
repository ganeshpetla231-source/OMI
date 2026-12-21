// End-to-end test of the installed OMI APK on an Android device or emulator.
//   1. Installs the APK, launches OMI, and attaches to its WebView.
//   2. On-device AI: model setup from the APK, Ask Omi streaming, JSON-structured output, embeddings.
//   3. On-device speech: Piper synthesizes a sentence and Whisper transcribes it back.
//   4. Offline PDF coach: upload -> text extraction -> indexing -> answering from the PDF.
//   5. Airplane mode: everything above still works, and every page renders.
//   6. Background sync (device-test builds): with the app closed, reconnecting uploads notes and PDFs
//      created offline to the (local test) cloud through WorkManager.
// Usage: node scripts/device-test.js [--apk path] [--skip-install] [--skip-sync]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(mobileRoot, '..');
const require = createRequire(path.join(repoRoot, 'Frontend', 'package.json'));
const { _android: android } = require('playwright');
const PDFDocument = createRequire(path.join(repoRoot, 'Backend', 'package.json'))('pdfkit');

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const sdk = process.env.ANDROID_HOME || 'C:\\Android\\sdk';
const adbPath = path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const apk = option('--apk', path.join(mobileRoot, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'));
const PACKAGE = 'com.omi.interview';
const CLOUD_PORT = 5055;
const outputDir = path.join(mobileRoot, 'test-results', 'device');
fs.mkdirSync(outputDir, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 600) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).slice(0, 300)}` : ''}`);
}

function adb(...command) {
  return execFileSync(adbPath, command, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePdf() {
  return new Promise((resolve) => {
    const document = new PDFDocument();
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.fontSize(14).text('OMI Phone Study Guide');
    document.moveDown().fontSize(11).text('The offline release of OMI is called project BLUE HERON. '
      + 'It runs the interview coach, speech recognition and the voice entirely on the phone. '
      + 'In the STAR method, the R stands for Result.');
    document.end();
  });
}

async function attachToWebView() {
  const [device] = await android.devices();
  if (!device) throw new Error('No Android device is available to Playwright.');
  const webView = await device.webView({ pkg: PACKAGE }, { timeout: 120_000 });
  const page = await webView.page();
  return { browser: device, page };
}

async function launch() {
  adb('shell', 'am', 'start', '-n', `${PACKAGE}/.MainActivity`);
  const attached = await attachToWebView();
  await attached.page.waitForFunction(() => Boolean(window.__omiRuntime), null, { timeout: 60_000 });
  return attached;
}

function setAirplane(enabled) {
  adb('shell', 'cmd', 'connectivity', 'airplane-mode', enabled ? 'enable' : 'disable');
}

function startCloud() {
  const child = spawn(process.execPath, [path.join(mobileRoot, 'scripts', 'test-cloud-server.cjs'), String(CLOUD_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Test cloud did not start: ${output}`)), 180_000);
    const onData = (data) => {
      output += data;
      const match = /TEST CLOUD READY \S+ uploads=(.+)/u.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve({ child, uploads: match[1].trim() });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (data) => { output += data; });
    child.on('exit', (code) => reject(new Error(`Test cloud exited ${code}: ${output}`)));
  });
}

async function cloudGet(route, token) {
  const response = await fetch(`http://127.0.0.1:${CLOUD_PORT}/api${route}`, { headers: { authorization: `Bearer ${token}` } });
  return response.json();
}

let browser;
let cloud;
try {
  check('a device is connected', adb('devices').split('\n').some((line) => /\tdevice$/u.test(line)), adb('devices'));
  if (!args.includes('--skip-install')) {
    const sizeMb = Math.round(fs.statSync(apk).size / 1024 / 1024);
    console.log(`Installing ${path.basename(apk)} (${sizeMb} MB)…`);
    adb('install', '-r', '-g', apk);
    check('APK installs', true, `${sizeMb} MB`);
  }
  adb('shell', 'pm', 'grant', PACKAGE, 'android.permission.RECORD_AUDIO');
  setAirplane(false);
  const deviceTestBuild = !args.includes('--skip-sync');
  if (deviceTestBuild) {
    cloud = await startCloud();
    adb('reverse', `tcp:${CLOUD_PORT}`, `tcp:${CLOUD_PORT}`);
  }

  ({ browser, page: globalThis.page } = await launch());
  const { page } = globalThis;
  check('OMI launches and its on-device runtime starts', true, page.url());

  const prepared = await page.evaluate(async () => {
    const started = performance.now();
    const result = await window.Capacitor.Plugins.OmiLlm.prepare();
    return { ...result, seconds: Math.round((performance.now() - started) / 1000) };
  });
  check('bundled AI models install from the APK and load', prepared.ready, JSON.stringify(prepared));

  const health = await page.evaluate(async () => (await fetch('/coach-api/health')).json());
  check('coach server reports the bundled models', health.chatModel?.available && health.embeddingModel?.available, JSON.stringify(health));

  const chat = await page.evaluate(async () => {
    const started = performance.now();
    const response = await fetch('/coach-api/interviewer/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Ask me one short interview question about teamwork.', mode: 'interview', language: 'en', history: [], speechEnabled: false }),
    });
    const text = await response.text();
    return { status: response.status, text, seconds: Math.round((performance.now() - started) / 1000) };
  });
  const chatText = [...chat.text.matchAll(/event: token\ndata: (.*)/gu)].map((match) => JSON.parse(match[1]).text || '').join('');
  check('Ask Omi answers with the on-device model', chat.status === 200 && chatText.trim().length > 10, `${chat.seconds}s: ${chatText.slice(0, 200)}`);

  const structured = await page.evaluate(async () => {
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      body: JSON.stringify({
        model: 'omi-mobile',
        stream: false,
        options: { temperature: 0, num_predict: 120 },
        format: { type: 'object', properties: { score: { type: 'integer' }, tip: { type: 'string' } }, required: ['score', 'tip'], additionalProperties: false },
        messages: [{ role: 'user', content: 'Score this interview answer from 1 to 10 and give one tip: "I led a team of three to ship a feature."' }],
      }),
    });
    return (await response.json()).message?.content;
  });
  let parsed = null;
  try { parsed = JSON.parse(structured); } catch { parsed = null; }
  check('structured (JSON schema) output is valid on device', Number.isInteger(parsed?.score) && typeof parsed?.tip === 'string', structured);

  const embedding = await page.evaluate(async () => {
    const response = await fetch('http://127.0.0.1:11434/api/embed', { method: 'POST', body: JSON.stringify({ model: 'nomic-embed-text', input: ['react hooks', 'useState and useEffect', 'cooking pasta'] }) });
    const { embeddings } = await response.json();
    const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
    return { length: embeddings[0].length, related: dot(embeddings[0], embeddings[1]), unrelated: dot(embeddings[0], embeddings[2]) };
  });
  check('on-device embeddings rank related text higher', embedding.length === 768 && embedding.related > embedding.unrelated, JSON.stringify(embedding));

  const speechHealth = await page.evaluate(async () => (await fetch('/coach-api/speech/health')).json());
  check('offline speech recognition and voices are available', speechHealth.transcription && speechHealth.voices?.en && speechHealth.voices?.hi, JSON.stringify(speechHealth));

  const roundTrip = await page.evaluate(async () => {
    const sentence = 'Teamwork means listening carefully and sharing the work.';
    let started = performance.now();
    const synth = await fetch('/coach-api/speech/synthesize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: sentence, language: 'en' }) });
    const wav = await synth.blob();
    const synthSeconds = (performance.now() - started) / 1000;
    started = performance.now();
    const form = new FormData();
    form.append('audio', new File([wav], 'answer.wav', { type: 'audio/wav' }));
    form.append('language', 'en');
    const transcribed = await fetch('/coach-api/speech/transcribe', { method: 'POST', body: form });
    const body = await transcribed.json();
    return { synthStatus: synth.status, bytes: wav.size, synthSeconds, transcribeSeconds: (performance.now() - started) / 1000, status: transcribed.status, transcript: body.transcript || JSON.stringify(body) };
  });
  const spoken = 'teamwork means listening carefully and sharing the work'.split(' ');
  const heard = new Set(String(roundTrip.transcript).toLowerCase().replace(/[^a-z\s]/gu, ' ').split(/\s+/u));
  const overlap = spoken.filter((word) => heard.has(word)).length / spoken.length;
  check('Piper speaks and Whisper understands it, fully on device', roundTrip.synthStatus === 200 && roundTrip.status === 200 && overlap >= 0.7, `${Math.round(overlap * 100)}% words: ${JSON.stringify(roundTrip)}`);

  const lipSync = await page.evaluate(async () => {
    const response = await fetch('/coach-api/interviewer/synthesize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'नमस्ते, आपका स्वागत है।', language: 'hi' }) });
    const body = await response.json();
    const audio = body.audioUrl ? await fetch(`/coach-api${body.audioUrl.slice(4)}`) : null;
    return { status: response.status, cues: body.mouthCues?.length || 0, audio: audio?.status, error: body.error?.message };
  });
  check('Hindi voice with lip-sync cues for the avatar', lipSync.status === 200 && lipSync.cues > 0 && lipSync.audio === 200, JSON.stringify(lipSync));

  const pdf = await makePdf();
  const askPdf = async (label) => {
    const upload = await page.evaluate(async (bytes) => {
      const form = new FormData();
      form.append('pdf', new File([new Uint8Array(bytes)], 'study-guide.pdf', { type: 'application/pdf' }));
      return (await fetch('/coach-api/documents/upload', { method: 'POST', body: form })).json();
    }, [...pdf]);
    const processed = await page.evaluate(async (id) => {
      for (let attempt = 0; attempt < 240; attempt += 1) {
        const document = await (await fetch(`/coach-api/documents/${id}/processing`)).json();
        if (['ready', 'failed'].includes(document.status)) return document;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return { status: 'timeout' };
    }, upload.id);
    check(`${label}: PDF is read and indexed on the phone`, processed.status === 'ready', JSON.stringify(processed));
    const answer = await page.evaluate(async (documentId) => {
      const response = await fetch('/coach-api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'What is the offline release of OMI called?', documentId, language: 'en' }) });
      return response.text();
    }, upload.id);
    const answerText = [...answer.matchAll(/event: token\ndata: (.*)/gu)].map((match) => JSON.parse(match[1]).text || '').join('');
    check(`${label}: questions are answered from the PDF`, /heron/iu.test(answerText), answerText.slice(0, 200));
    return upload.id;
  };
  await askPdf('online');
  await page.screenshot({ path: path.join(outputDir, '01-home.png') });

  // ---- No network at all -------------------------------------------------------------------------
  if (cloud) {
    await page.evaluate(({ email }) => window.__omiTest.signIn({ name: 'Device Tester', email, password: 'Password1' }), { email: 'device-tester@example.com' });
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__omiRuntime), null, { timeout: 60_000 });
    const signedIn = await page.evaluate(() => JSON.parse(localStorage.getItem('talkready_user') || 'null'));
    check('signing in with internet stores a lasting session', Boolean(signedIn?.id), JSON.stringify(signedIn));
    // Cut the phone's only route to the test cloud for the offline phase.
    adb('reverse', '--remove', `tcp:${CLOUD_PORT}`);
  }
  setAirplane(true);
  await sleep(4000);
  const offline = await page.evaluate(() => navigator.onLine);
  check('airplane mode is on (no network)', offline === false, `navigator.onLine=${offline}`);

  const offlineChat = await page.evaluate(async () => {
    const response = await fetch('/coach-api/interviewer/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Explain the STAR method in one sentence.', mode: 'teach', language: 'en', history: [], speechEnabled: false }),
    });
    return response.text();
  });
  const offlineText = [...offlineChat.matchAll(/event: token\ndata: (.*)/gu)].map((match) => JSON.parse(match[1]).text || '').join('');
  check('Ask Omi works in airplane mode', offlineText.trim().length > 10, offlineText.slice(0, 200));
  const offlineDocument = await askPdf('airplane mode');

  if (cloud) {
    const note = await page.evaluate(() => window.__omiTest.createNote({ title: 'Offline note from the phone', content: 'Written in airplane mode. STAR = Situation, Task, Action, Result.' }));
    check('a note can be written offline', Boolean(note?.id), JSON.stringify(note).slice(0, 200));
  }

  for (const route of ['/dashboard', '/practice', '/questions', '/notes', '/resume', '/interview/setup', '/interview/offline-coach', '/reports', '/reports/progress', '/feedback', '/settings', '/profile', '/help']) {
    await page.goto(`https://localhost${route}`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await page.waitForFunction(() => Boolean(window.__omiRuntime), null, { timeout: 60_000 });
    await page.waitForTimeout(2500);
    const text = await page.evaluate(() => document.body.innerText.replace(/\s+/gu, ' ').slice(0, 140));
    const name = route.replace(/\//gu, '-').replace(/^-/u, '') || 'home';
    await page.screenshot({ path: path.join(outputDir, `page-${name}.png`) });
    check(`offline: ${route} works`, text.length > 20 && !/something went wrong|unexpected application error/iu.test(text), text);
  }

  // ---- Background sync with the app closed -------------------------------------------------------
  if (cloud) {
    const pending = await page.evaluate(() => window.__omiTest.pendingCount());
    check('offline work is waiting for upload', pending >= 2, `pending=${pending}`);
    await page.evaluate(() => window.__omiTest.scheduleBackgroundSync());
    const token = await page.evaluate(() => localStorage.getItem('talkready_token'));
    await browser.close();
    browser = null;
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await sleep(3000);
    adb('shell', 'am', 'kill', PACKAGE);
    await sleep(2000);
    let running = '';
    try { running = adb('shell', 'pidof', PACKAGE); } catch { running = ''; }
    check('OMI is closed', running === '', running ? `pid ${running}` : 'not running');

    adb('reverse', `tcp:${CLOUD_PORT}`, `tcp:${CLOUD_PORT}`);
    adb('logcat', '-c');
    setAirplane(false);
    let uploaded = false;
    let log = '';
    for (let attempt = 0; attempt < 90 && !uploaded; attempt += 1) {
      await sleep(5000);
      log = adb('logcat', '-d', '-s', 'OmiSync:*');
      uploaded = /Background sync:/u.test(log);
    }
    check('reconnecting runs sync in the background without opening OMI', uploaded, log.split('\n').filter((line) => /OmiSync/u.test(line)).slice(-3).join(' | '));
    const files = fs.existsSync(cloud.uploads) ? fs.readdirSync(cloud.uploads) : [];
    check('the PDF added offline reached the cloud', files.some((file) => file === `offline-coach-pdf-${offlineDocument}.pdf`), files.join(', '));
    const notes = await cloudGet('/notes', token);
    const items = notes.data?.items || notes.data || [];
    check('the note written offline reached the cloud', items.some((item) => item.title === 'Offline note from the phone'), JSON.stringify(items).slice(0, 200));
  }
} catch (error) {
  check('device test completed', false, error.stack);
} finally {
  try { setAirplane(false); } catch { /* device gone */ }
  await browser?.close().catch(() => undefined);
  cloud?.child?.kill();
}

fs.writeFileSync(path.join(outputDir, 'device-test.json'), JSON.stringify(results, null, 2));
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} device checks passed.`);
process.exit(failed.length ? 1 : 0);
