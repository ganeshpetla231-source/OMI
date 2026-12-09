import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { createApp as createLocalApp } from '../server/app.js';
import { createDocumentProcessor, openPdfDocument } from '../server/pdf-processing.js';
import { createDocumentStorage } from '../server/storage.js';

const TEST_TOKEN = 'pdf-test-token';
const TEST_OWNER_ID = 'test-owner';

function createApp(options = {}) {
  return createLocalApp({
    verifyToken: (token) => token === TEST_TOKEN ? TEST_OWNER_ID : null,
    ...options,
  });
}

function makeTextPdf(text) {
  const content = `BT /F1 16 Tf 72 720 Td (${text.replace(/[()\\]/gu, '\\$&')}) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'binary');
}

function makeScannedTextPdf(text) {
  const width = 1400;
  const height = 300;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#000000';
  context.font = '72px sans-serif';
  context.fillText(text, 60, 190);
  const pixels = context.getImageData(0, 0, width, height).data;
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let source = 0, target = 0; source < pixels.length; source += 4, target += 3) {
    rgb[target] = pixels[source];
    rgb[target + 1] = pixels[source + 1];
    rgb[target + 2] = pixels[source + 2];
  }
  const compressed = deflateSync(rgb);
  const content = 'q 720 0 0 154 0 0 cm /Im1 Do Q\n';
  const image = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`),
    compressed,
    Buffer.from('\nendstream')
  ]);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 154] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
    image,
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  let length = chunks[0].length;
  for (let index = 0; index < objects.length; index += 1) {
    const header = Buffer.from(`${index + 1} 0 obj\n`);
    const object = Buffer.isBuffer(objects[index]) ? objects[index] : Buffer.from(objects[index]);
    const footer = Buffer.from('\nendobj\n');
    offsets.push(length);
    chunks.push(header, object, footer);
    length += header.length + object.length + footer.length;
  }
  const xrefOffset = length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref));
  return Buffer.concat(chunks);
}

async function writePaddedPdf(filePath, text, size) {
  const pdf = makeTextPdf(text);
  const xref = pdf.lastIndexOf(Buffer.from('xref\n0 '));
  assert.notEqual(xref, -1);
  const prefix = pdf.subarray(0, xref);
  const xrefSection = pdf.subarray(xref).toString('binary');
  let padding = size - pdf.length;
  let suffix;
  for (;;) {
    suffix = Buffer.from(xrefSection.replace(/startxref\n\d+\n/u, `startxref\n${xref + padding}\n`), 'binary');
    const adjustedPadding = size - prefix.length - suffix.length;
    if (adjustedPadding === padding) break;
    padding = adjustedPadding;
  }

  const handle = await fs.open(filePath, 'w');
  try {
    await handle.write(prefix, 0, prefix.length, 0);
    const spaces = Buffer.alloc(8 * 1024 * 1024, 0x20);
    for (let offset = 0; offset < padding; offset += spaces.length) {
      const length = Math.min(spaces.length, padding - offset);
      await handle.write(spaces, 0, length, prefix.length + offset);
    }
    await handle.write(suffix, 0, suffix.length, prefix.length + padding);
  } finally {
    await handle.close();
  }
}

async function withServer(app, run, cookieJar = { value: '' }) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, baseUrl);
    if (url.origin !== baseUrl) return originalFetch(input, options);
    const headers = new Headers(options.headers || {});
    if (!cookieJar.guestMode && !headers.has('authorization')) {
      headers.set('authorization', `Bearer ${TEST_TOKEN}`);
    }
    if (cookieJar.value && !headers.has('cookie')) headers.set('cookie', cookieJar.value);
    const response = await originalFetch(input, { ...options, headers });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookieJar.value = setCookie.split(';', 1)[0];
    return response;
  };
  try {
    await run(baseUrl);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function uploadFile(baseUrl, filePath, filename) {
  const boundary = `omi-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const prefix = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="pdf"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`);
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  return fs.stat(filePath).then(({ size }) => new Promise((resolve, reject) => {
    const request = http.request(new URL('/api/documents/upload', baseUrl), {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': prefix.length + size + suffix.length,
        authorization: `Bearer ${TEST_TOKEN}`
      }
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('error', reject);
    request.write(prefix);
    const stream = createReadStream(filePath);
    stream.on('error', (error) => request.destroy(error));
    stream.on('end', () => request.end(suffix));
    stream.pipe(request, { end: false });
  }));
}

function createMemoryStorage(initialDocument, existingPages = new Map()) {
  let document = { ownerId: 'test-owner', ...initialDocument };
  return {
    pages: existingPages,
    async list() {
      return [{ ...document }];
    },
    async findMetadata(id) {
      return id === document.id ? { ...document } : null;
    },
    async save(updated) {
      document = { ...updated };
      return { ...document };
    },
    async savePageChunks(id, page, chunks, ownerId) {
      assert.equal(id, document.id);
      assert.equal(ownerId, document.ownerId);
      assert.ok(chunks.every((chunk) => chunk.ownerId === ownerId));
      existingPages.set(page, chunks);
    },
    get document() {
      return document;
    }
  };
}

test('PDF.js extracts text from a local PDF and releases its worker', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-reader-test-'));
  const filePath = path.join(root, 'text.pdf');
  await fs.writeFile(filePath, makeTextPdf('Local PDF parsing works with no OCR fallback.'));
  let reader;
  try {
    reader = await openPdfDocument(filePath);
    assert.equal(reader.pageCount, 1);
    const page = await reader.getPage(1);
    assert.equal(page.page, 1);
    assert.match(page.text, /Local PDF parsing works with no OCR fallback/u);
  } finally {
    await reader?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('PDF.js reads a 1 MB PDF and extracts its page text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-large-range-test-'));
  const filePath = path.join(root, 'large.pdf');
  await writePaddedPdf(filePath, 'Large local PDF range loading works.', 1024 * 1024);
  let reader;
  try {
    reader = await openPdfDocument(filePath);
    assert.equal(reader.pageCount, 1);
    const page = await reader.getPage(1);
    assert.match(page.text, /Large local PDF range loading works/u);
    assert.equal((await fs.stat(filePath)).size, 1024 * 1024);
  } finally {
    await reader?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('PDF.js processes a 120 MB PDF using bounded byte ranges', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-120mb-process-test-'));
  const id = 'large-range-doc';
  const uploadDirectory = path.join(root, 'uploads');
  const documentStorage = createDocumentStorage(path.join(root, 'data', 'documents.json'));
  await fs.mkdir(uploadDirectory, { recursive: true });
  await documentStorage.save({
    id,
    ownerId: 'test-owner',
    name: 'large-range.pdf',
    uploadedAt: new Date().toISOString(),
    pageCount: 0,
    processedPages: 0,
    chunkCount: 0,
    totalTextCharacters: 0,
    pageFiles: true,
    ready: false,
    status: 'queued',
    error: null,
    chunks: []
  });
  await writePaddedPdf(
    path.join(uploadDirectory, `${id}.pdf`),
    '120 MB PDF range processing works.',
    120 * 1024 * 1024
  );
  const processor = createDocumentProcessor({
    documentStorage,
    uploadDirectory,
    ollama: { embed: async (texts) => texts.map(() => [1, 0]) },
    logger: { error() {} }
  });

  try {
    await processor.enqueue(id, 'test-owner');
    const document = await documentStorage.find(id);
    assert.equal(document.status, 'ready');
    assert.equal(document.pageCount, 1);
    assert.equal(document.processedPages, 1);
    assert.match(document.chunks[0].text, /120 MB PDF range processing works/u);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('PDF.js runs local OCR on a scanned page', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-ocr-test-'));
  const filePath = path.join(root, 'scanned.pdf');
  await fs.writeFile(filePath, makeScannedTextPdf('Offline OCR Test'));
  let reader;
  try {
    reader = await openPdfDocument(filePath);
    const page = await reader.getPage(1);
    assert.match(page.text, /Offline OCR/u);
  } finally {
    await reader?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('multipart uploads stream PDFs up to the configured 500 MB limit to disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-large-upload-test-'));
  const uploadDirectory = path.join(root, 'uploads');
  const documents = [];
  const app = createApp({
    documentStorage: {
      list: async () => documents,
      findMetadata: async (id) => documents.find((document) => document.id === id) || null,
      save: async (document) => { documents.push(document); }
    },
    documentProcessor: { enqueue: async () => {} },
    uploadDirectory,
    uploadLimitBytes: 500 * 1024 * 1024
  });

  try {
    await withServer(app, async (baseUrl) => {
      for (const sizeMb of [1, 20, 120, 500]) {
        const size = sizeMb * 1024 * 1024;
        const source = path.join(root, `source-${sizeMb}mb.pdf`);
        await writePaddedPdf(source, `Streamed PDF ${sizeMb} MB.`, size);
        const response = await uploadFile(baseUrl, source, path.basename(source));
        assert.equal(response.status, 202);
        assert.equal((await fs.stat(path.join(uploadDirectory, `${response.body.id}.pdf`))).size, size);
        assert.equal(response.body.status, 'queued');
      }
      assert.equal(documents.length, 4);
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('page chunks persist separately and are hydrated when a document is opened', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-page-storage-test-'));
  const storage = createDocumentStorage(path.join(root, 'documents.json'));
  const chunk = { id: 'chunk-1', text: 'page text', pages: [1], embedding: [1, 0] };

  try {
    await storage.save({
      id: 'page-doc',
      ownerId: 'test-owner',
      name: 'pages.pdf',
      pageFiles: true,
      chunkCount: 1,
      chunks: []
    });
    await storage.savePageChunks('page-doc', 1, [{ ...chunk, ownerId: 'test-owner' }], 'test-owner');
    const metadata = await storage.findMetadata('page-doc', 'test-owner');
    const document = await storage.find('page-doc', 'test-owner');

    assert.equal(Object.hasOwn(metadata, 'chunks'), false);
    assert.deepEqual(document.chunks, [{ ...chunk, ownerId: 'test-owner' }]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('processing recovery resumes after the last persisted page', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-resume-test-'));
  const id = 'resume-doc';
  const documentStorage = createDocumentStorage(path.join(root, 'data', 'documents.json'));
  await documentStorage.save({
    id,
    ownerId: 'test-owner',
    name: 'resume.pdf',
    uploadedAt: new Date().toISOString(),
    pageCount: 3,
    processedPages: 1,
    chunkCount: 1,
    totalTextCharacters: 20,
    pageFiles: true,
    ready: true,
    status: 'processing',
    error: null,
    chunks: []
  });
  await documentStorage.savePageChunks(id, 1, [
    { id: 'existing', ownerId: 'test-owner', text: 'page one', pages: [1], embedding: [1, 0] }
  ], 'test-owner');
  const processedPages = [];
  await fs.writeFile(path.join(root, `${id}.pdf`), '%PDF-1.7');
  const processor = createDocumentProcessor({
    documentStorage,
    uploadDirectory: root,
    ollama: { embed: async (texts) => texts.map(() => [1, 0]) },
    openPdf: async () => ({
      pageCount: 3,
      getPage: async (page) => {
        processedPages.push(page);
        return { page, text: `Page ${page} has useful interview content.` };
      },
      close: async () => {}
    }),
    logger: { error() {} }
  });

  try {
    await processor.recover();
    const metadata = await documentStorage.findMetadata(id, 'test-owner');
    const document = await documentStorage.find(id, 'test-owner');
    assert.deepEqual(processedPages, [2, 3]);
    assert.equal(metadata.status, 'ready');
    assert.equal(metadata.processedPages, 3);
    assert.equal(metadata.chunkCount, 3);
    assert.deepEqual(document.chunks.map((chunk) => chunk.pages[0]), [1, 2, 3]);
    await assert.rejects(fs.stat(path.join(root, `${id}.pdf`)), { code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('blank PDFs fail with a visible no-readable-text message', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-empty-test-'));
  const id = 'blank-doc';
  const documentStorage = createMemoryStorage({
    id,
    name: 'blank.pdf',
    uploadedAt: new Date().toISOString(),
    pageCount: 0,
    processedPages: 0,
    chunkCount: 0,
    totalTextCharacters: 0,
    pageFiles: true,
    ready: false,
    status: 'queued',
    error: null
  });
  await fs.writeFile(path.join(root, `${id}.pdf`), '%PDF-1.7');
  const processor = createDocumentProcessor({
    documentStorage,
    uploadDirectory: root,
    ollama: { embed: async () => [] },
    openPdf: async () => ({
      pageCount: 1,
      getPage: async (page) => ({ page, text: '   ' }),
      close: async () => {}
    }),
    logger: { error() {} }
  });

  try {
    await processor.enqueue(id, 'test-owner');
    assert.equal(documentStorage.document.status, 'failed');
    assert.match(documentStorage.document.error, /No readable text/u);
    await assert.rejects(fs.stat(path.join(root, `${id}.pdf`)), { code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('password-protected PDFs surface an unlock instruction', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-password-test-'));
  const id = 'password-doc';
  const documentStorage = createMemoryStorage({
    id,
    name: 'protected.pdf',
    uploadedAt: new Date().toISOString(),
    pageCount: 0,
    processedPages: 0,
    chunkCount: 0,
    totalTextCharacters: 0,
    pageFiles: true,
    ready: false,
    status: 'queued',
    error: null
  });
  await fs.writeFile(path.join(root, `${id}.pdf`), '%PDF-1.7');
  const processor = createDocumentProcessor({
    documentStorage,
    uploadDirectory: root,
    openPdf: async () => {
      const error = new Error('Password required.');
      error.name = 'PasswordException';
      throw error;
    },
    logger: { error() {} }
  });

  try {
    await processor.enqueue(id, 'test-owner');
    assert.equal(documentStorage.document.status, 'failed');
    assert.equal(documentStorage.document.error, 'This PDF is password-protected. Remove its password and upload an unlocked copy.');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('corrupted PDFs are marked failed with an explicit repair message', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-pdf-corrupt-test-'));
  const id = 'corrupt-doc';
  const documentStorage = createMemoryStorage({
    id,
    name: 'corrupt.pdf',
    uploadedAt: new Date().toISOString(),
    pageCount: 0,
    processedPages: 0,
    chunkCount: 0,
    totalTextCharacters: 0,
    pageFiles: true,
    ready: false,
    status: 'queued',
    error: null
  });
  await fs.writeFile(path.join(root, `${id}.pdf`), 'not a pdf');
  const processor = createDocumentProcessor({
    documentStorage,
    uploadDirectory: root,
    logger: { error() {} }
  });

  try {
    await processor.enqueue(id, 'test-owner');
    assert.equal(documentStorage.document.status, 'failed');
    assert.match(documentStorage.document.error, /corrupted or invalid/u);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
