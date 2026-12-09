import { localServiceRequest, localSpeechApiBase } from './localSpeechApi';

export async function listLocalDocuments() {
  const response = await localServiceRequest(`${localSpeechApiBase}/documents`);
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The local PDF service returned an invalid document list.');
  }
  if (!response.ok) {
    throw new Error(result?.error?.message || result?.message || `Local PDF listing failed (${response.status}).`);
  }
  if (!Array.isArray(result)) throw new Error('The local PDF service returned an invalid document list.');
  return result;
}

export async function uploadLocalDocument(file) {
  const form = new FormData();
  form.append('pdf', file, file.name);
  const response = await localServiceRequest(`${localSpeechApiBase}/documents/upload`, {
    method: 'POST',
    body: form,
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The local PDF service returned an invalid upload response.');
  }
  if (!response.ok) {
    throw new Error(result?.error?.message || result?.message || `Local PDF upload failed (${response.status}).`);
  }
  if (typeof result?.id !== 'string' || typeof result?.name !== 'string') {
    throw new Error('The local PDF service returned an invalid uploaded document.');
  }
  return result;
}

export async function deleteAllLocalDocuments() {
  const response = await localServiceRequest(`${localSpeechApiBase}/documents`, { method: 'DELETE' });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The local PDF service returned an invalid deletion response.');
  }
  if (!response.ok) {
    throw new Error(result?.error?.message || result?.message || `Local PDF deletion failed (${response.status}).`);
  }
  if (!Number.isInteger(result?.deleted) || result.deleted < 0) {
    throw new Error('The local PDF service returned an invalid deletion result.');
  }
  return result;
}
