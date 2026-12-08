import { apiClient } from './client';
import { GUEST_MODE_KEY, getStoredToken } from '../../utils/authStorage';
import { deleteRecord, getRecord, getAllRecords, putRecord } from '../offline/db';
import { enqueueSyncOperation, getSyncQueue } from '../offline/syncQueue';

function assertResumeAccess() {
  if (localStorage.getItem(GUEST_MODE_KEY) === 'true' || !getStoredToken()) {
    const error = new Error('Sign in to upload and manage resumes.');
    error.code = 'RESUME_ACCOUNT_REQUIRED';
    throw error;
  }
}

function resumeFrom(response) {
  const resume = response.data?.resume || response.data?.item || response.data;
  if (!resume?.id) throw new Error('The server returned an invalid resume.');
  return resume;
}

function itemsFrom(response) {
  const payload = response.data;
  return Array.isArray(payload) ? payload : payload?.items || payload?.resumes || [];
}

async function cacheResume(resume) {
  await putRecord('resumes', resume);
  return resume;
}

function makeMockId() {
  return `mock_resume_${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

const mockExtraction = {
  education: [{ degree: 'Bachelor of Technology', institution: 'Sample University' }],
  skills: ['JavaScript', 'React', 'Communication'],
  projects: [{ title: 'Sample project', description: 'A project included in mock resume extraction.' }],
  experience: [{ title: 'Software Developer', organization: 'Sample Company' }],
};

export const mockResumesApi = {
  async upload(file, onProgress) {
    assertResumeAccess();
    onProgress?.(0);
    const now = new Date().toISOString();
    const resume = await cacheResume({
      id: makeMockId(),
      originalName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      extracted: structuredClone(mockExtraction),
      extractionStatus: 'completed',
      createdAt: now,
      updatedAt: now,
      isMock: true,
    });
    onProgress?.(100);
    return resume;
  },
  async list() {
    assertResumeAccess();
    return (await getAllRecords('resumes')).sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  },
  async get(id) {
    assertResumeAccess();
    const resume = await getRecord('resumes', id);
    if (!resume) {
      const error = new Error('Resume not found.');
      error.status = 404;
      throw error;
    }
    return resume;
  },
  async remove(id) {
    assertResumeAccess();
    await deleteRecord('resumes', id);
    return { id };
  },
};

export const realResumesApi = {
  async upload(file, onProgress) {
    assertResumeAccess();
    const formData = new FormData();
    formData.append('resume', file);
    const response = await apiClient.post('/resumes', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 0,
      onUploadProgress(event) {
        if (event.total) onProgress?.(Math.round((event.loaded / event.total) * 100));
      },
    });
    onProgress?.(100);
    return cacheResume(resumeFrom(response));
  },
  async list() {
    assertResumeAccess();
    const response = await apiClient.get('/resumes');
    const pendingDeletes = new Set((await getSyncQueue())
      .filter((entry) => entry.type === 'resumes.remove' && entry.status !== 'synced')
      .map((entry) => entry.localId));
    const resumes = itemsFrom(response).filter((resume) => !pendingDeletes.has(resume.id));
    await Promise.all(resumes.map(cacheResume));
    return resumes;
  },
  async get(id) {
    assertResumeAccess();
    const pendingDelete = (await getSyncQueue()).some((entry) => (
      entry.type === 'resumes.remove' && entry.status !== 'synced' && entry.localId === id
    ));
    if (pendingDelete) {
      const error = new Error('Resume not found.');
      error.status = 404;
      throw error;
    }
    const response = await apiClient.get(`/resumes/${encodeURIComponent(id)}`);
    return cacheResume(resumeFrom(response));
  },
  async remove(id) {
    assertResumeAccess();
    try {
      await apiClient.delete(`/resumes/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
    await deleteRecord('resumes', id);
    for (const entry of await getSyncQueue()) {
      if (entry.type === 'resumes.remove' && entry.localId === id && entry.status !== 'synced') {
        await deleteRecord('syncQueue', entry.id);
      }
    }
    return { id };
  },
};

function sourceApi() {
  return import.meta.env.VITE_USE_MOCK === 'true' ? mockResumesApi : realResumesApi;
}

function shouldFallback(error) {
  return error?.code === 'NETWORK_ERROR' || error?.status >= 500;
}

function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

async function localList() {
  assertResumeAccess();
  return (await getAllRecords('resumes')).sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

async function localGet(id) {
  assertResumeAccess();
  const resume = await getRecord('resumes', id);
  if (!resume) {
    const error = new Error('Resume not found.');
    error.status = 404;
    throw error;
  }
  return resume;
}

async function removeLocallyAndQueue(id) {
  assertResumeAccess();
  await deleteRecord('resumes', id);
  await enqueueSyncOperation('resumes.remove', { resumeId: id }, {
    localId: id,
    idempotencyKey: `resumes.remove:${id}`,
  });
  return { id, offline: true };
}

async function call(method, args) {
  const api = sourceApi();
  if (api === mockResumesApi) return api[method](...args);
  if (!isOnline() && method === 'list') return localList();
  if (!isOnline() && method === 'get') return localGet(args[0]);
  try {
    return await api[method](...args);
  } catch (error) {
    if (!shouldFallback(error)) throw error;
    if (method === 'list') return localList();
    if (method === 'get') return localGet(args[0]);
    if (method === 'remove') return removeLocallyAndQueue(args[0]);
    throw error;
  }
}

export const resumesApi = {
  upload: (...args) => sourceApi().upload(...args),
  list: (...args) => call('list', args),
  get: (...args) => call('get', args),
  remove: (...args) => call('remove', args),
};
