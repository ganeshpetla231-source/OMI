import { deleteRecord, getAllRecords, getRecord, putRecord } from './db';

const SESSION_STORE = 'interviewerSessions';
const MODEL_SETTING_KEY = 'aiInterviewerModel';

export async function listInterviewerSessions() {
  return (await getAllRecords(SESSION_STORE))
    .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
}

export async function getInterviewerSession(id) {
  return getRecord(SESSION_STORE, id);
}

export async function saveInterviewerSession(session) {
  if (!session?.id || !Array.isArray(session.messages)) {
    throw new TypeError('An AI Interviewer session needs an id and messages.');
  }
  return putRecord(SESSION_STORE, session);
}

export async function deleteInterviewerSession(id) {
  return deleteRecord(SESSION_STORE, id);
}

export async function getInterviewerModelPreference() {
  return (await getRecord('settings', MODEL_SETTING_KEY))?.value || null;
}

export async function saveInterviewerModelPreference(model) {
  if (typeof model !== 'string' || !model.trim() || model.length > 120) {
    throw new TypeError('Choose an installed local AI model.');
  }
  const saved = await putRecord('settings', { key: MODEL_SETTING_KEY, value: model.trim() });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('omi:interviewer-model-change', { detail: saved.value }));
  }
  return saved;
}
