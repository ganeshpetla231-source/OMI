// POSIX path helpers for the on-device runtime (paths live in the IndexedDB file system).
import { normalize as normalizeVfs } from './vfs.js';

export const sep = '/';
export const delimiter = ':';

export function normalize(value) {
  return normalizeVfs(value);
}

export function join(...parts) {
  return normalizeVfs(parts.filter((part) => part !== undefined && part !== '').join('/'));
}

export function resolve(...parts) {
  let resolved = '';
  for (const part of parts) {
    if (!part) continue;
    resolved = String(part).startsWith('/') ? String(part) : `${resolved}/${part}`;
  }
  return normalizeVfs(resolved || '/');
}

export function dirname(value) {
  const normalized = normalizeVfs(value);
  const index = normalized.lastIndexOf('/');
  return index <= 0 ? '/' : normalized.slice(0, index);
}

export function basename(value, extension) {
  const name = String(value).replace(/\\/gu, '/').replace(/\/+$/u, '').split('/').pop() || '';
  return extension && name.endsWith(extension) ? name.slice(0, -extension.length) : name;
}

export function extname(value) {
  const name = basename(value);
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index) : '';
}

export function relative(from, to) {
  const fromParts = normalizeVfs(from).split('/').filter(Boolean);
  const toParts = normalizeVfs(to).split('/').filter(Boolean);
  while (fromParts.length && toParts.length && fromParts[0] === toParts[0]) {
    fromParts.shift();
    toParts.shift();
  }
  return [...fromParts.map(() => '..'), ...toParts].join('/');
}

export function isAbsolute(value) {
  return String(value).startsWith('/');
}

const path = { sep, delimiter, normalize, join, resolve, dirname, basename, extname, relative, isAbsolute };
path.posix = path;
export const posix = path;
export default path;
