// Uploads the signed-in user's on-device coach files (PDFs and recorded interview answers) to the OMI
// cloud API once the phone is online, and applies queued cloud deletions. Files stay on the phone until
// the cloud confirms them, so nothing is lost while offline.
import * as vfs from './node/vfs.js';
import { config } from './coach/env.js';

const DELETIONS_KEY = 'omi_cloud_document_deletions';
const TOKEN_KEY = 'talkready_token';
const USER_KEY = 'talkready_user';

export function cloudOutboxPath(id) {
  return `${config.dataDir}/cloud-outbox/${id}.pdf`;
}

export function cloudApiBase() {
  return String(import.meta.env.VITE_API_URL || '').replace(/\/+$/u, '');
}

function signedInUser() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token || localStorage.getItem('talkready_guest_mode') === 'true') return null;
  try {
    const user = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
    return user?.id ? { id: String(user.id), token } : null;
  } catch {
    return null;
  }
}

async function cloudRequest(path, options, token) {
  const fetchImpl = globalThis.__omiOriginalFetch || fetch;
  const headers = new Headers(options.headers || {});
  headers.set('authorization', `Bearer ${token}`);
  const response = await fetchImpl(`${cloudApiBase()}${path}`, { ...options, headers });
  if (!response.ok) {
    const error = new Error(`Cloud upload failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response.json().catch(() => ({}));
}

async function pendingDeletions() {
  try {
    return JSON.parse(localStorage.getItem(DELETIONS_KEY) || '[]');
  } catch {
    return [];
  }
}

export async function pendingCoachUploads() {
  const user = signedInUser();
  if (!user) return 0;
  const { documentStorage, speechStorage } = await import('../../../project/server/storage.js');
  const documents = (await documentStorage.list(user.id)).filter((item) => !item.cloudinaryStatus || item.cloudinaryStatus === 'pending');
  const audio = (await speechStorage.list(user.id)).filter((item) => !item.cloudinaryStatus || item.cloudinaryStatus === 'pending');
  return documents.length + audio.length + (await pendingDeletions()).length;
}

let activeSync = null;

export function syncCoachUploads() {
  if (!activeSync) activeSync = runSync().finally(() => { activeSync = null; });
  return activeSync;
}

async function runSync() {
  const user = signedInUser();
  const result = { uploaded: 0, deleted: 0, failed: 0, pending: 0 };
  if (!user || !cloudApiBase()) return result;
  const { documentStorage, speechStorage } = await import('../../../project/server/storage.js');

  const remaining = [];
  for (const deletion of await pendingDeletions()) {
    if (deletion.ownerId && deletion.ownerId !== user.id) {
      remaining.push(deletion);
      continue;
    }
    try {
      await cloudRequest(`/device-uploads/offline-coach-pdf/${encodeURIComponent(deletion.id)}`, { method: 'DELETE' }, user.token);
      result.deleted += 1;
    } catch (error) {
      if (error.status === 404) result.deleted += 1;
      else remaining.push(deletion);
    }
  }
  localStorage.setItem(DELETIONS_KEY, JSON.stringify(remaining));

  for (const document of await documentStorage.list(user.id)) {
    if (document.cloudinaryStatus && document.cloudinaryStatus !== 'pending') continue;
    const outbox = cloudOutboxPath(document.id);
    let file;
    try {
      file = await vfs.readBlob(outbox);
    } catch {
      continue;
    }
    const form = new FormData();
    form.append('kind', 'offline-coach-pdf');
    form.append('assetId', document.id);
    form.append('name', document.name || 'document.pdf');
    form.append('file', new File([file], document.name || `${document.id}.pdf`, { type: 'application/pdf' }));
    try {
      const uploaded = await cloudRequest('/device-uploads', { method: 'POST', body: form }, user.token);
      await documentStorage.updateCloudinary(document.id, user.id, {
        cloudinaryStatus: 'uploaded',
        cloudinaryPublicId: uploaded?.data?.publicId || uploaded?.publicId || null,
        cloudinaryResourceType: 'raw',
      });
      await vfs.rm(outbox, { force: true });
      result.uploaded += 1;
    } catch (error) {
      result.failed += 1;
      if (error.status === 401) break;
    }
  }

  for (const asset of await speechStorage.list(user.id)) {
    if (asset.cloudinaryStatus && asset.cloudinaryStatus !== 'pending') continue;
    let file;
    try {
      file = await vfs.readBlob(asset.filePath);
    } catch {
      continue;
    }
    const form = new FormData();
    form.append('kind', 'interview-audio');
    form.append('assetId', asset.id);
    form.append('file', new File([file], `${asset.id}.wav`, { type: 'audio/wav' }));
    try {
      const uploaded = await cloudRequest('/device-uploads', { method: 'POST', body: form }, user.token);
      await speechStorage.updateCloudinary(asset.id, user.id, {
        cloudinaryStatus: 'uploaded',
        cloudinaryPublicId: uploaded?.data?.publicId || uploaded?.publicId || null,
        cloudinaryResourceType: 'video',
      });
      await vfs.rm(asset.filePath, { force: true });
      result.uploaded += 1;
    } catch (error) {
      result.failed += 1;
      if (error.status === 401) break;
    }
  }

  result.pending = await pendingCoachUploads();
  return result;
}
