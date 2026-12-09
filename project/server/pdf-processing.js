import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas, DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
import { createWorker } from 'tesseract.js';
import { chunkPages } from './rag.js';
import { config } from './env.js';
import { documentStorage as defaultDocumentStorage } from './storage.js';
import { ollama as defaultOllama } from './ollama.js';

const MAX_TEXT_CHARACTERS = 5_000_000;
const MAX_RENDER_PIXELS = 18_000_000;
const EMBEDDING_BATCH_SIZE = 32;
const PDF_RANGE_CHUNK_SIZE = 8 * 1024 * 1024;

globalThis.DOMMatrix ??= DOMMatrix;
globalThis.ImageData ??= ImageData;
globalThis.Path2D ??= Path2D;

async function createLocalOcrWorker() {
  const assets = path.join(config.projectRoot, 'client', 'public', 'assets');
  return createWorker('eng+tel', 1, {
    corePath: path.join(assets, 'ocr'),
    langPath: path.join(assets, 'tessdata'),
    gzip: true,
    cacheMethod: 'none'
  });
}

export async function openPdfDocument(filePath) {
  const fileHandle = await fs.open(filePath, 'r');
  let size;
  let initialData;
  try {
    ({ size } = await fileHandle.stat());
    const initialLength = Math.min(size, PDF_RANGE_CHUNK_SIZE);
    const initialBuffer = Buffer.allocUnsafe(initialLength);
    const { bytesRead } = await fileHandle.read(initialBuffer, 0, initialLength, 0);
    if (bytesRead !== initialLength) {
      throw new Error('Could not read the initial PDF bytes from disk.');
    }
    initialData = new Uint8Array(initialBuffer.buffer, initialBuffer.byteOffset, bytesRead);
  } catch (error) {
    await fileHandle.close();
    throw error;
  }

  let loadingTask;
  let rangeError;
  const range = new pdfjs.PDFDataRangeTransport(size, initialData, true);
  range.requestDataRange = (begin, end) => {
    void (async () => {
      try {
        const buffer = Buffer.allocUnsafe(end - begin);
        const { bytesRead } = await fileHandle.read(buffer, 0, buffer.length, begin);
        if (bytesRead !== buffer.length) {
          throw new Error(`Could not read PDF bytes ${begin}-${end} from disk.`);
        }
        range.onDataRange(begin, new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
      } catch (error) {
        rangeError = error;
        void loadingTask?.destroy().catch((destroyError) => {
          rangeError = new AggregateError([error, destroyError], 'Could not load a PDF byte range.');
        });
      }
    })();
  };
  loadingTask = pdfjs.getDocument({
    range,
    rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
    disableStream: true,
    disableAutoFetch: true,
    useSystemFonts: true,
    verbosity: 0
  });
  let pdf;
  let ocrWorker;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    try {
      await loadingTask.destroy();
    } finally {
      await fileHandle.close();
    }
    throw rangeError || error;
  }

  return {
    pageCount: pdf.numPages,
    async getPage(pageNumber) {
      let page;
      try {
        page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        let text = content.items
          .filter((item) => typeof item.str === 'string')
          .map((item) => item.str)
          .join(' ')
          .replace(/\s+/gu, ' ')
          .trim();

        if (text.replace(/\s/gu, '').length < 24) {
          ocrWorker ??= await createLocalOcrWorker();
          const initialViewport = page.getViewport({ scale: 1.5 });
          const scale = Math.min(1, Math.sqrt(MAX_RENDER_PIXELS / (initialViewport.width * initialViewport.height)));
          const viewport = page.getViewport({ scale: 1.5 * scale });
          const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          const result = await ocrWorker.recognize(canvas.toBuffer('image/png'));
          text = result.data.text.trim();
          canvas.width = 0;
          canvas.height = 0;
        }

        return { page: pageNumber, text };
      } catch (error) {
        throw rangeError || error;
      } finally {
        page?.cleanup();
      }
    },
    async close() {
      try {
        await ocrWorker?.terminate();
      } finally {
        try {
          await loadingTask.destroy();
        } finally {
          await fileHandle.close();
        }
      }
    }
  };
}

function processingErrorMessage(error) {
  if (error?.code === 'ENOENT') {
    return 'The uploaded PDF file is missing. Upload it again to continue.';
  }
  if (error?.name === 'PasswordException') {
    return 'This PDF is password-protected. Remove its password and upload an unlocked copy.';
  }
  if (error?.name === 'InvalidPDFException' || error?.name === 'FormatError') {
    return 'This PDF is corrupted or invalid and could not be read.';
  }
  if (error?.code === 'PDF_TOO_MANY_PAGES' || error?.code === 'PDF_TEXT_TOO_LARGE' || error?.code === 'EMPTY_PDF') {
    return error.message;
  }
  if (/ECONNREFUSED|fetch failed|OLLAMA_OFFLINE/iu.test(error?.message || '')) {
    return 'Local Ollama is unavailable. Start Ollama and upload this PDF again.';
  }
  return `PDF processing failed: ${error?.message || 'Unknown processing error.'}`;
}

async function unlinkIfPresent(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function createDocumentProcessor({
  ollama = defaultOllama,
  documentStorage = defaultDocumentStorage,
  uploadDirectory = path.join(config.dataDir, 'uploads'),
  openPdf = openPdfDocument,
  maxPdfPages = config.maxPdfPages,
  logger = console
} = {}) {
  const queue = [];
  const jobs = new Map();
  const cancelled = new Set();
  let running = false;

  function throwIfCancelled(id, ownerId) {
    if (!cancelled.has(`${ownerId}\u0000${id}`)) return;
    const error = new Error('PDF processing was cancelled because the document was deleted.');
    error.code = 'DOCUMENT_DELETION_REQUESTED';
    throw error;
  }

  async function processDocument(id, ownerId) {
    const filePath = path.join(uploadDirectory, `${id}.pdf`);
    let document;
    let reader;
    let removeUpload = false;

    try {
      throwIfCancelled(id, ownerId);
      document = documentStorage.findMetadata
        ? await documentStorage.findMetadata(id, ownerId)
        : await documentStorage.find(id, ownerId);
      if (!document || document.ownerId !== ownerId) throw new Error('The uploaded document record could not be found.');
      if (document.status === 'ready') return;

      reader = await openPdf(filePath);
      if (reader.pageCount > maxPdfPages) {
        const error = new Error(`This PDF is too long. Maximum: ${maxPdfPages} pages.`);
        error.code = 'PDF_TOO_MANY_PAGES';
        throw error;
      }

      document.pageFiles = true;
      document.pageCount = reader.pageCount;
      document.status = 'processing';
      document.error = null;
      await documentStorage.save(document);

      let totalCharacters = Number(document.totalTextCharacters || 0);
      for (let pageNumber = Number(document.processedPages || 0) + 1; pageNumber <= reader.pageCount; pageNumber += 1) {
        throwIfCancelled(id, ownerId);
        const page = await reader.getPage(pageNumber);
        if (typeof page.text !== 'string') {
          throw new Error(`Could not extract text from PDF page ${pageNumber}.`);
        }
        totalCharacters += page.text.length;
        if (totalCharacters > MAX_TEXT_CHARACTERS) {
          const error = new Error('Extracted PDF text is too large to store safely (maximum 5 million characters).');
          error.code = 'PDF_TEXT_TOO_LARGE';
          throw error;
        }

        const chunks = chunkPages([{ page: pageNumber, text: page.text }]);
        const savedChunks = [];
        for (let offset = 0; offset < chunks.length; offset += EMBEDDING_BATCH_SIZE) {
          const batch = chunks.slice(offset, offset + EMBEDDING_BATCH_SIZE);
          const embeddings = await ollama.embed(batch.map((chunk) => chunk.text), { ownerId });
          throwIfCancelled(id, ownerId);
          if (!Array.isArray(embeddings) || embeddings.length !== batch.length
            || embeddings.some((embedding) => !Array.isArray(embedding) || embedding.length === 0)) {
            throw new Error('The local embedding model returned an invalid response.');
          }
          savedChunks.push(...batch.map((chunk, index) => ({
            id: randomUUID(),
            ownerId,
            text: chunk.text,
            pages: chunk.pages,
            embedding: embeddings[index]
          })));
        }

        throwIfCancelled(id, ownerId);
        await documentStorage.savePageChunks(id, pageNumber, savedChunks, ownerId);
        document.processedPages = pageNumber;
        document.totalTextCharacters = totalCharacters;
        document.chunkCount = Number(document.chunkCount || 0) + savedChunks.length;
        document.ready = document.chunkCount > 0;
        await documentStorage.save(document);
      }

      if (!document.chunkCount) {
        const error = new Error('No readable text was found. The PDF may be blank or its scan may be unclear.');
        error.code = 'EMPTY_PDF';
        throw error;
      }

      document.status = 'ready';
      document.error = null;
      await documentStorage.save(document);
      removeUpload = true;
    } catch (error) {
      removeUpload = true;
      if (document && error.code !== 'DOCUMENT_DELETION_REQUESTED') {
        document.status = 'failed';
        document.error = processingErrorMessage(error);
        await documentStorage.save(document);
      }
      logger.error(`PDF processing failed for ${id}:`, error);
    } finally {
      await reader?.close();
      if (removeUpload) await unlinkIfPresent(filePath);
    }
  }

  async function runQueue() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const { id, ownerId, resolve } = queue.shift();
        try {
          await processDocument(id, ownerId);
        } catch (error) {
          logger.error(`Could not persist PDF processing state for ${id}:`, error);
        } finally {
          jobs.delete(`${ownerId}\u0000${id}`);
          resolve();
        }
      }
    } finally {
      running = false;
      if (queue.length) void runQueue();
    }
  }

  function enqueue(id, ownerId) {
    if (typeof ownerId !== 'string' || !ownerId) throw new TypeError('An owner is required to process a PDF.');
    const key = `${ownerId}\u0000${id}`;
    if (jobs.has(key)) return jobs.get(key);
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    jobs.set(key, promise);
    queue.push({ id, ownerId, resolve });
    void runQueue();
    return promise;
  }

  async function cancel(id, ownerId) {
    const key = `${ownerId}\u0000${id}`;
    cancelled.add(key);
    try {
      await jobs.get(key);
    } finally {
      cancelled.delete(key);
    }
  }

  async function recover() {
    const documents = (await documentStorage.list()).filter((document) => document.ownerId);
    await Promise.all(documents
      .filter((document) => document.status === 'queued' || document.status === 'processing')
      .map((document) => enqueue(document.id, document.ownerId)));
    await Promise.all(documents
      .filter((document) => document.status === 'ready' || document.status === 'failed')
      .map((document) => unlinkIfPresent(path.join(uploadDirectory, `${document.id}.pdf`))));
  }

  return { enqueue, recover, cancel };
}

export const documentProcessor = createDocumentProcessor();
