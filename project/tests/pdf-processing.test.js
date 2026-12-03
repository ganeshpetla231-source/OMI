import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDocumentProcessor, openPdfDocument } from '../server/pdf-processing.js';
import { createDocumentStorage } from '../server/storage.js';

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

function createMemoryStorage(initialDocument, existingPages = new Map()) {
  let document = { ...initialDocument };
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
    async savePageChunks(id, page, chunks) {
      assert.equal(id, document.id);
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

test('page chunks persist separately and are hydrated when a document is opened', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-page-storage-test-'));
  const storage = createDocumentStorage(path.join(root, 'documents.json'));
  const chunk = { id: 'chunk-1', text: 'page text', pages: [1], embedding: [1, 0] };

  try {
    await storage.save({
      id: 'page-doc',
      name: 'pages.pdf',
      pageFiles: true,
      chunkCount: 1,
      chunks: []
    });
    await storage.savePageChunks('page-doc', 1, [chunk]);
    const metadata = await storage.findMetadata('page-doc');
    const document = await storage.find('page-doc');

    assert.equal(Object.hasOwn(metadata, 'chunks'), false);
    assert.deepEqual(document.chunks, [chunk]);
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
    { id: 'existing', text: 'page one', pages: [1], embedding: [1, 0] }
  ]);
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
    const metadata = await documentStorage.findMetadata(id);
    const document = await documentStorage.find(id);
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
    await processor.enqueue(id);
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
    await processor.enqueue(id);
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
    await processor.enqueue(id);
    assert.equal(documentStorage.document.status, 'failed');
    assert.match(documentStorage.document.error, /corrupted or invalid/u);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
