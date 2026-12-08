import * as pdfjs from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MAX_FILE_BYTES = 500 * 1024 * 1024;
const MAX_PAGES = 100;
const OCR_ASSETS = '/assets';

export async function extractPdf(file, onProgress = () => {}) {
  if (!file || file.type !== 'application/pdf') {
    throw new Error('Please choose a PDF file.');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('PDF is too large. Maximum file size is 500 MB.');
  }

  let loadingTask;
  let ocrWorker;
  try {
    loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer() });
    const pdf = await loadingTask.promise;
    if (pdf.numPages > MAX_PAGES) {
      throw new Error(`PDF is too long. Maximum: ${MAX_PAGES} pages.`);
    }
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      let text = textContent.items
        .filter((item) => 'str' in item)
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/gu, ' ')
        .trim();

      if (text.replace(/\s/gu, '').length < 24) {
        if (!ocrWorker) {
          ocrWorker = await createWorker('eng', 1, {
            workerPath: `${OCR_ASSETS}/ocr/worker.min.js`,
            corePath: `${OCR_ASSETS}/ocr`,
            langPath: `${OCR_ASSETS}/tessdata`,
            gzip: true
          });
        }
        const viewport = page.getViewport({ scale: 1.5 });
        const scale = Math.min(1, Math.sqrt(18_000_000 / (viewport.width * viewport.height)));
        const renderViewport = page.getViewport({ scale: 1.5 * scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(renderViewport.width);
        canvas.height = Math.ceil(renderViewport.height);
        const context = canvas.getContext('2d', { willReadFrequently: true });
        await page.render({ canvasContext: context, viewport: renderViewport }).promise;
        const result = await ocrWorker.recognize(canvas);
        text = result.data.text.trim();
        canvas.width = 0;
        canvas.height = 0;
      }

      pages.push({ page: pageNumber, text });
      onProgress({ phase: 'extract', page: pageNumber, total: pdf.numPages });
    }
    return pages;
  } catch (error) {
    if (error.message.includes('PDF is too long') || error.message.includes('PDF is too large')) throw error;
    throw new Error(`Could not read this PDF: ${error.message}`);
  } finally {
    await ocrWorker?.terminate();
    await loadingTask?.destroy();
  }
}
