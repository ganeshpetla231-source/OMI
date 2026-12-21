// Lets a person who has signed in on this phone before sign in again without internet. Only a salted
// PBKDF2 digest of the password is stored (never the password), together with the account profile and
// the last cloud session token.
const STORE_KEY = 'omi_offline_accounts';
const ITERATIONS = 210_000;

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function writeStore(store) {
  localStorage.setItem(STORE_KEY, JSON.stringify(store));
}

function emailKey(email) {
  return String(email || '').trim().toLowerCase();
}

function toBase64(bytes) {
  let text = '';
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

async function digest(password, salt, iterations = ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

function constantTimeEqual(left, right) {
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

export async function rememberAccount(email, password, session) {
  const key = emailKey(email);
  if (!key || !password || !session?.user || !session?.token) return;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await digest(password, salt);
  const store = readStore();
  store[key] = {
    salt: toBase64(salt),
    hash: toBase64(hash),
    iterations: ITERATIONS,
    user: session.user,
    token: session.token,
    savedAt: new Date().toISOString(),
  };
  writeStore(store);
}

export function updateRememberedSession(userId, updates) {
  const store = readStore();
  let changed = false;
  for (const entry of Object.values(store)) {
    if (String(entry.user?.id) === String(userId)) {
      if (updates.token) entry.token = updates.token;
      if (updates.user) entry.user = { ...entry.user, ...updates.user };
      changed = true;
    }
  }
  if (changed) writeStore(store);
}

export async function signInOffline(email, password) {
  const entry = readStore()[emailKey(email)];
  if (!entry) return null;
  const hash = await digest(password, fromBase64(entry.salt), entry.iterations || ITERATIONS);
  if (!constantTimeEqual(hash, fromBase64(entry.hash))) return null;
  return { user: entry.user, token: entry.token, offline: true };
}

export function hasRememberedAccount(email) {
  return Boolean(readStore()[emailKey(email)]);
}
