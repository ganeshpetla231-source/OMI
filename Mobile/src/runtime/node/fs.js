// Callback/sync node:fs surface used by the coach modules, backed by the device file system.
import promises, * as vfs from './vfs.js';

function callbackify(operation) {
  return (...args) => {
    const callback = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const result = operation(...args);
    if (callback) result.then((value) => callback(null, value), (error) => callback(error));
    return result;
  };
}

export const mkdir = callbackify(vfs.mkdir);
export const readFile = callbackify(vfs.readFile);
export const writeFile = callbackify(vfs.writeFile);
export const unlink = callbackify(vfs.unlink);

export function existsSync() {
  return false;
}

export function readFileSync(filePath) {
  const error = new Error(`ENOENT: synchronous reads are unavailable on device, '${filePath}'`);
  error.code = 'ENOENT';
  throw error;
}

export function mkdirSync() {}

export { promises };
export default { promises, mkdir, readFile, writeFile, unlink, existsSync, readFileSync, mkdirSync };
