// @napi-rs/canvas stand-in: the WebView already has a real canvas. Tesseract.js accepts the canvas
// element directly, so toBuffer() returns it instead of encoding a PNG.
export function createCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.toBuffer = () => canvas;
  return canvas;
}
export const DOMMatrix = globalThis.DOMMatrix;
export const ImageData = globalThis.ImageData;
export const Path2D = globalThis.Path2D;
