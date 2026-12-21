import { describe, expect, test, beforeEach } from 'vitest';
import express from '../src/runtime/express.js';
import multer from '../src/runtime/multer.js';
import * as vfs from '../src/runtime/node/vfs.js';
import path from '../src/runtime/node/path.js';
import { createHash } from '../src/runtime/node/crypto.js';
import { routeFor } from '../src/runtime/interceptor.js';
import { grammarForFormat } from '../src/runtime/ollamaBridge.js';
import { energyMouthCues } from '../src/runtime/coach/speech.js';

describe('device file system', () => {
  beforeEach(async () => {
    await vfs.rm('/t', { recursive: true, force: true });
  });

  test('writes, reads, lists, renames and removes files', async () => {
    await vfs.writeFile('/t/a/one.json', '{"x":1}');
    await vfs.writeFile('/t/a/two.bin', new Uint8Array([1, 2, 3]));
    expect(await vfs.readFile('/t/a/one.json', 'utf8')).toBe('{"x":1}');
    expect([...(await vfs.readFile('/t/a/two.bin'))]).toEqual([1, 2, 3]);
    expect((await vfs.readdir('/t/a')).sort()).toEqual(['one.json', 'two.bin']);
    const entries = await vfs.readdir('/t', { withFileTypes: true });
    expect(entries.map((entry) => [entry.name, entry.isDirectory()])).toEqual([['a', true]]);
    await vfs.rename('/t/a/one.json', '/t/b/moved.json');
    await expect(vfs.readFile('/t/a/one.json')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await vfs.readFile('/t/b/moved.json', 'utf8')).toBe('{"x":1}');
    await vfs.rm('/t', { recursive: true });
    await expect(vfs.access('/t/b/moved.json')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('supports exclusive creation and ranged reads', async () => {
    await vfs.writeFile('/t/secret', 'abc', { flag: 'wx' });
    await expect(vfs.writeFile('/t/secret', 'x', { flag: 'wx' })).rejects.toMatchObject({ code: 'EEXIST' });
    await vfs.writeFile('/t/data', new Uint8Array([10, 20, 30, 40, 50]));
    const handle = await vfs.open('/t/data', 'r');
    expect((await handle.stat()).size).toBe(5);
    const buffer = new Uint8Array(2);
    const { bytesRead } = await handle.read(buffer, 0, 2, 2);
    expect(bytesRead).toBe(2);
    expect([...buffer]).toEqual([30, 40]);
  });
});

describe('node helpers', () => {
  test('path joins like POSIX', () => {
    expect(path.join('/omi/project', '..', 'Frontend', 'a.json')).toBe('/omi/Frontend/a.json');
    expect(path.basename('/x/y/report.pdf', '.pdf')).toBe('report');
    expect(path.extname('a/b.tar.gz')).toBe('.gz');
    expect(path.dirname('/a/b/c')).toBe('/a/b');
  });

  test('sha256 matches the known digest', () => {
    expect(createHash('sha256').update('abc').digest('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('express shim', () => {
  test('routes with params, JSON bodies, middleware, and error handlers', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', (request, _response, next) => {
      request.ownerId = 'owner-1';
      next();
    });
    app.post('/api/items/:id', async (request, response) => {
      response.status(201).json({ id: request.params.id, owner: request.ownerId, body: request.body });
    });
    app.get('/api/fail', async () => {
      throw Object.assign(new Error('nope'), { status: 418 });
    });
    app.use((error, _request, response, _next) => {
      response.status(error.status || 500).json({ error: error.message });
    });

    const created = await app.handle({ method: 'POST', url: '/api/items/abc?x=1', headers: { 'content-type': 'application/json' }, body: '{"name":"n"}' });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: 'abc', owner: 'owner-1', body: { name: 'n' } });
    const failed = await app.handle({ method: 'GET', url: '/api/fail' });
    expect(failed.status).toBe(418);
    expect(await failed.json()).toEqual({ error: 'nope' });
    const missing = await app.handle({ method: 'GET', url: '/nothing' });
    expect(missing.status).toBe(404);
  });

  test('streams server-sent events and reports client disconnects', async () => {
    const app = express();
    let closed = false;
    app.get('/stream', (_request, response) => {
      response.status(200).set({ 'content-type': 'text/event-stream' });
      response.flushHeaders();
      response.once('close', () => { closed = true; });
      response.write('event: token\ndata: {"text":"a"}\n\n');
      setTimeout(() => {
        response.write('event: done\ndata: {}\n\n');
        response.end();
      }, 10);
    });
    const response = await app.handle({ method: 'GET', url: '/stream' });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const text = await response.text();
    expect(text).toContain('event: token');
    expect(text).toContain('event: done');
    expect(closed).toBe(true);
  });

  test('multer stores uploads in the device file system', async () => {
    const app = express();
    const upload = multer({
      storage: multer.diskStorage({
        destination: (_request, _file, callback) => callback(null, '/t/uploads'),
        filename: (_request, _file, callback) => callback(null, 'doc.pdf'),
      }),
      limits: { fileSize: 1024, files: 1 },
    }).single('pdf');
    app.post('/upload', upload, async (request, response) => {
      response.json({ file: request.file, contents: await vfs.readFile(request.file.path, 'utf8'), body: request.body });
    });
    app.use((error, _request, response, _next) => response.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ code: error.code }));

    const form = new FormData();
    form.append('pdf', new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' }));
    form.append('note', 'hello');
    const response = await app.handle({ method: 'POST', url: '/upload', body: form });
    const result = await response.json();
    expect(result.file).toMatchObject({ originalname: 'notes.pdf', mimetype: 'application/pdf', path: '/t/uploads/doc.pdf', size: 8 });
    expect(result.contents).toBe('%PDF-1.4');
    expect(result.body).toEqual({ note: 'hello' });

    const large = new FormData();
    large.append('pdf', new File([new Uint8Array(2048)], 'big.pdf', { type: 'application/pdf' }));
    const rejected = await app.handle({ method: 'POST', url: '/upload', body: large });
    expect(rejected.status).toBe(413);
  });
});

describe('request routing', () => {
  const base = 'https://localhost/dashboard';
  test('sends local services to the device runtime and everything else to the network', () => {
    expect(routeFor('/coach-api/interviewer/chat', base)).toEqual({ kind: 'coach', url: '/api/interviewer/chat' });
    expect(routeFor('/api/documents?x=1', base)).toEqual({ kind: 'coach', url: '/api/documents?x=1' });
    expect(routeFor('http://127.0.0.1:11434/api/chat', base)).toEqual({ kind: 'model', url: 'http://127.0.0.1:11434/api/chat' });
    expect(routeFor('https://omi-api.onrender.com/api/auth/login', base)).toBeNull();
    expect(routeFor('/assets/app.js', base)).toBeNull();
  });
});

describe('structured output grammar', () => {
  test('converts an Ollama JSON schema format into a llama.cpp grammar', () => {
    const grammar = grammarForFormat({
      type: 'object',
      properties: { score: { type: 'integer' }, feedback: { type: 'string' } },
      required: ['score', 'feedback'],
      additionalProperties: false,
    });
    expect(grammar).toContain('root ::=');
    expect(grammar).toContain('score');
    expect(grammarForFormat('json')).toContain('root   ::= object');
    expect(grammarForFormat(undefined)).toBe('');
  });
});

describe('lip-sync cues', () => {
  test('follow the loudness of synthesized speech', () => {
    const sampleRate = 16000;
    const samples = new Int16Array(sampleRate);
    for (let index = sampleRate / 2; index < sampleRate; index += 1) samples[index] = Math.round(Math.sin(index / 5) * 12000);
    const header = new ArrayBuffer(44);
    const view = new DataView(header);
    const write = (offset, text) => [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
    write(0, 'RIFF'); view.setUint32(4, 36 + samples.byteLength, true); write(8, 'WAVE'); write(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, samples.byteLength, true);
    const wav = new Uint8Array(44 + samples.byteLength);
    wav.set(new Uint8Array(header));
    wav.set(new Uint8Array(samples.buffer), 44);
    const cues = energyMouthCues(Buffer.from(wav));
    expect(cues[0]).toMatchObject({ start: 0, value: 'X' });
    expect(cues.some((cue) => cue.value !== 'X' && cue.start >= 0.45)).toBe(true);
    expect(cues.at(-1).end).toBeCloseTo(1, 1);
  });
});
