// Verifies the background sync page (what Android's WorkManager job loads with OMI closed): work made
// offline (a note and an Offline Coach PDF) reaches the test cloud when background-sync.html runs.
// Needs the device-test web build (npm run build:devicetest).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(mobileRoot, '..');
const { chromium } = createRequire(path.join(repoRoot, 'Frontend', 'package.json'))('playwright');
const port = 5182;
const origin = `http://127.0.0.1:${port}`;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).slice(0, 250)}` : ''}`); };

function start(command, args, ready, env = {}) {
  const child = spawn(process.execPath, [command, ...args], { cwd: mobileRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(output)), 180_000);
    const onData = (data) => { output += data; const match = ready.exec(output); if (match) { clearTimeout(timer); resolve({ child, match }); } };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });
}

const cloud = await start(path.join(mobileRoot, 'scripts', 'test-cloud-server.cjs'), ['5055'], /TEST CLOUD READY \S+ uploads=(.+)/u, { OMI_TEST_ORIGINS: origin });
const uploads = cloud.match[1].trim();
const preview = await start(path.join(mobileRoot, 'node_modules', 'vite', 'bin', 'vite.js'), ['preview', '--config', 'vite.mobile.config.js', '--port', String(port), '--strictPort'], new RegExp(String(port)));
const browser = await chromium.launch({ executablePath: process.env.OMI_TEST_CHROME || 'C:/Users/YTC CHINTAPALLI/AppData/Local/ms-playwright/chromium-1194/chrome-win/chrome.exe' });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => Boolean(window.__omiTest), null, { timeout: 30_000 });
  const session = await page.evaluate(() => window.__omiTest.signIn({ name: 'Sync Tester', email: 'sync-tester@example.com', password: 'Password1' }));
  check('signed in to the cloud', Boolean(session?.token));

  // Offline: the cloud is unreachable while the work is created.
  await context.route('http://127.0.0.1:5055/**', (route) => route.abort('internetdisconnected'));
  const note = await page.evaluate(() => window.__omiTest.createNote({ title: 'Background sync note', content: 'Created while offline.' }));
  check('note saved locally while offline', String(note?.id).startsWith('local_'), note?.id);
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
  const upload = await page.evaluate(async (bytes) => {
    const form = new FormData();
    form.append('pdf', new File([new Uint8Array(bytes)], 'offline.pdf', { type: 'application/pdf' }));
    return (await fetch('/coach-api/documents/upload', { method: 'POST', body: form })).json();
  }, [...pdf]);
  await page.waitForTimeout(1500);
  const pending = await page.evaluate(() => window.__omiTest.pendingCount());
  check('offline work is waiting for upload', pending >= 2, `pending=${pending}`);
  await page.close();
  await context.unroute('http://127.0.0.1:5055/**');

  // What the Android worker does: open background-sync.html on the app origin and wait for its result.
  const worker = await context.newPage();
  const finished = new Promise((resolve) => worker.on('console', (message) => {
    if (message.text().startsWith('[omi-background-sync]')) resolve(JSON.parse(message.text().slice('[omi-background-sync] '.length)));
  }));
  await worker.goto(`${origin}/background-sync.html`);
  const summary = await Promise.race([finished, new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 120_000))]);
  check('background sync page finishes and reports nothing pending', summary.ok && summary.pending === 0, JSON.stringify(summary));
  const notes = await (await fetch('http://127.0.0.1:5055/api/notes', { headers: { authorization: `Bearer ${session.token}` } })).json();
  const items = notes.data?.items || notes.data || [];
  check('offline note reached the cloud', items.some((item) => item.title === 'Background sync note'), items.map((item) => item.title).join(', '));
  const files = fs.readdirSync(uploads);
  check('offline PDF reached the cloud', files.includes(`offline-coach-pdf-${upload.id}.pdf`), files.join(', '));
} catch (error) {
  check('background sync test completed', false, error.stack);
} finally {
  await browser.close();
  preview.child.kill();
  cloud.child.kill();
}
const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} background sync checks passed.`);
process.exit(failed ? 1 : 0);
