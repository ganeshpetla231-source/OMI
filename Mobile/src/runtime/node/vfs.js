// A small Node-style file system kept in IndexedDB, so the OMI coach server modules can run
// unchanged inside the Android WebView. Files are stored as Blobs (binary) or strings (text);
// directories are implicit in the stored paths. Everything stays on the device.
import { Buffer } from 'buffer';

const DATABASE = 'omi-device-files';
const STORE = 'files';
let databasePromise;

function openDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'path' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        databasePromise = undefined;
        reject(request.error);
      };
    });
  }
  return databasePromise;
}

async function transaction(mode, run) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    Promise.resolve(run(store)).then((value) => { result = value; }, reject);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('File transaction aborted.'));
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function normalize(filePath) {
  const parts = [];
  for (const part of String(filePath).replace(/\\/gu, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

function fsError(code, message, filePath) {
  const error = new Error(`${code}: ${message}, '${filePath}'`);
  error.code = code;
  error.path = filePath;
  return error;
}

async function getEntry(filePath) {
  const key = normalize(filePath);
  return transaction('readonly', (store) => requestValue(store.get(key)));
}

async function childEntries(directory) {
  const prefix = normalize(directory) === '/' ? '/' : `${normalize(directory)}/`;
  return transaction('readonly', (store) => requestValue(store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))));
}

function toStoredData(data, encoding) {
  if (typeof data === 'string') return { data, text: true, size: new TextEncoder().encode(data).length };
  if (data instanceof Blob) return { data, text: false, size: data.size };
  if (data && typeof data.arrayBuffer === 'function' && typeof data.size === 'number') {
    return { data: new Blob([data], { type: data.type }), text: false, size: data.size };
  }
  if (data instanceof ArrayBuffer) return { data: new Blob([data]), text: false, size: data.byteLength };
  if (ArrayBuffer.isView(data)) {
    const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    return { data: new Blob([copy]), text: false, size: data.byteLength };
  }
  if (data === undefined || data === null) return { data: '', text: true, size: 0 };
  return toStoredData(String(data), encoding);
}

async function entryBytes(entry) {
  if (entry.text) return Buffer.from(entry.data, 'utf8');
  return Buffer.from(await entry.data.arrayBuffer());
}

function optionsEncoding(options) {
  return typeof options === 'string' ? options : options?.encoding;
}

async function ensureParents(store, filePath) {
  const parts = normalize(filePath).split('/').filter(Boolean);
  for (let index = 1; index < parts.length; index += 1) {
    const dirPath = `/${parts.slice(0, index).join('/')}`;
    const existing = await requestValue(store.get(dirPath));
    if (!existing) store.put({ path: dirPath, type: 'dir', mtimeMs: Date.now() });
  }
}

export async function readFile(filePath, options) {
  const entry = await getEntry(filePath);
  if (!entry || entry.type !== 'file') throw fsError('ENOENT', 'no such file or directory, open', filePath);
  const encoding = optionsEncoding(options);
  if (encoding) {
    if (entry.text) return entry.data;
    return (await entryBytes(entry)).toString(encoding);
  }
  return entryBytes(entry);
}

export async function readBlob(filePath) {
  const entry = await getEntry(filePath);
  if (!entry || entry.type !== 'file') throw fsError('ENOENT', 'no such file or directory, open', filePath);
  return entry.text ? new Blob([entry.data], { type: 'text/plain' }) : entry.data;
}

export async function writeFile(filePath, data, options) {
  const key = normalize(filePath);
  const flag = typeof options === 'object' ? options?.flag : undefined;
  const stored = toStoredData(data, optionsEncoding(options));
  await transaction('readwrite', async (store) => {
    if (flag === 'wx' && await requestValue(store.get(key))) throw fsError('EEXIST', 'file already exists, open', filePath);
    await ensureParents(store, key);
    store.put({ path: key, type: 'file', ...stored, mtimeMs: Date.now() });
  });
}

export async function appendFile(filePath, data) {
  let previous = '';
  try {
    previous = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await writeFile(filePath, previous + String(data));
}

export async function mkdir(dirPath) {
  const key = normalize(dirPath);
  await transaction('readwrite', async (store) => {
    await ensureParents(store, `${key}/x`);
  });
  return key;
}

export async function mkdtemp(prefix) {
  const dirPath = `${prefix}${Math.random().toString(36).slice(2, 8)}`;
  await mkdir(dirPath);
  return normalize(dirPath);
}

function direntFor(entry) {
  const name = entry.path.split('/').pop();
  return {
    name,
    isFile: () => entry.type === 'file',
    isDirectory: () => entry.type === 'dir',
  };
}

export async function readdir(dirPath, options) {
  const base = normalize(dirPath);
  const entries = await childEntries(base);
  const children = entries.filter((entry) => {
    const rest = entry.path.slice(base === '/' ? 1 : base.length + 1);
    return rest && !rest.includes('/');
  });
  if (!children.length) {
    const self = await getEntry(base);
    if (!self) throw fsError('ENOENT', 'no such file or directory, scandir', dirPath);
  }
  return options?.withFileTypes ? children.map(direntFor) : children.map((entry) => entry.path.split('/').pop());
}

export async function stat(filePath) {
  const entry = await getEntry(filePath);
  if (!entry) throw fsError('ENOENT', 'no such file or directory, stat', filePath);
  return {
    size: entry.size || 0,
    mtimeMs: entry.mtimeMs,
    mtime: new Date(entry.mtimeMs),
    isFile: () => entry.type === 'file',
    isDirectory: () => entry.type === 'dir',
  };
}

export async function access(filePath) {
  const entry = await getEntry(filePath);
  if (!entry) throw fsError('ENOENT', 'no such file or directory, access', filePath);
}

export async function unlink(filePath) {
  const key = normalize(filePath);
  await transaction('readwrite', async (store) => {
    const entry = await requestValue(store.get(key));
    if (!entry || entry.type !== 'file') throw fsError('ENOENT', 'no such file or directory, unlink', filePath);
    store.delete(key);
  });
}

export async function rm(filePath, { recursive = false, force = false } = {}) {
  const key = normalize(filePath);
  await transaction('readwrite', async (store) => {
    const entry = await requestValue(store.get(key));
    if (!entry) {
      if (!force) throw fsError('ENOENT', 'no such file or directory, rm', filePath);
      return;
    }
    store.delete(key);
    if (entry.type === 'dir') {
      if (!recursive) throw fsError('EISDIR', 'is a directory, rm', filePath);
      store.delete(IDBKeyRange.bound(`${key}/`, `${key}/\uffff`));
    }
  });
}

export async function rename(from, to) {
  const source = normalize(from);
  const target = normalize(to);
  await transaction('readwrite', async (store) => {
    const entry = await requestValue(store.get(source));
    if (!entry) throw fsError('ENOENT', 'no such file or directory, rename', from);
    await ensureParents(store, target);
    store.put({ ...entry, path: target, mtimeMs: Date.now() });
    store.delete(source);
  });
}

export async function copyFile(from, to) {
  const entry = await getEntry(from);
  if (!entry || entry.type !== 'file') throw fsError('ENOENT', 'no such file or directory, copyfile', from);
  await writeFile(to, entry.data);
}

export async function open(filePath, flags = 'r') {
  if (!String(flags).startsWith('r')) throw fsError('ENOTSUP', 'only read handles are supported', filePath);
  const blob = await readBlob(filePath);
  return {
    async stat() {
      return { size: blob.size, isFile: () => true, isDirectory: () => false };
    },
    async read(buffer, offset = 0, length = buffer.length, position = 0) {
      const slice = new Uint8Array(await blob.slice(position, position + length).arrayBuffer());
      buffer.set(slice, offset);
      return { bytesRead: slice.length, buffer };
    },
    async readFile(options) {
      const bytes = Buffer.from(await blob.arrayBuffer());
      const encoding = optionsEncoding(options);
      return encoding ? bytes.toString(encoding) : bytes;
    },
    async close() {},
  };
}

export async function listFiles(prefix = '/') {
  return (await childEntries(prefix)).filter((entry) => entry.type === 'file').map((entry) => entry.path);
}

const promises = {
  readFile,
  writeFile,
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  stat,
  access,
  unlink,
  rm,
  rename,
  copyFile,
  open,
};

export default promises;
