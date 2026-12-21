// pdf.js for the WebView: the legacy build, with a worker that carries the modern-API polyfills.
import '../modernApis.js';
import { GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from './pdf-worker.js?worker&url';

GlobalWorkerOptions.workerSrc = workerUrl;
export * from 'pdfjs-dist/legacy/build/pdf.mjs';
