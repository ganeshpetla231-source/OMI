// Tiny stand-ins for Node built-ins that the coach modules import but do not need on device.
export const performance = globalThis.performance;
export function fileURLToPath(value) {
  return new URL(String(value)).pathname;
}
export function pathToFileURL(value) {
  return new URL(`file://${value}`);
}
export function tmpdir() {
  return '/tmp';
}
export function cpus() {
  return Array.from({ length: navigator.hardwareConcurrency || 4 }, () => ({}));
}
export function spawn() {
  throw new Error('Child processes are not available on device.');
}
export function createRequire() {
  return () => {
    throw new Error('CommonJS modules are not available on device.');
  };
}
export class StringDecoder {
  constructor(encoding = 'utf8') {
    this.decoder = new TextDecoder(encoding === 'utf8' ? 'utf-8' : encoding);
  }
  write(chunk) {
    return this.decoder.decode(chunk, { stream: true });
  }
  end(chunk) {
    return this.decoder.decode(chunk);
  }
}
export default { performance, fileURLToPath, pathToFileURL, tmpdir, cpus, spawn, createRequire, StringDecoder };
