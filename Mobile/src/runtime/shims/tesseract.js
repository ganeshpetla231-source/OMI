// Tesseract OCR with the worker, WebAssembly core, and English/Telugu language data bundled in the app.
import { createWorker as createBrowserWorker } from 'tesseract.js';

export function createWorker(languages, oem, options = {}) {
  return createBrowserWorker(languages, oem, {
    ...options,
    workerPath: '/assets/ocr/worker.min.js',
    corePath: '/assets/ocr',
    langPath: '/assets/tessdata',
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'none',
  });
}
export default { createWorker };
