// Mobile resumes: uploading works offline. The resume is read on the phone (the same section and skill
// extraction the OMI server uses), saved locally, available for interview questions immediately, and
// uploaded to the cloud by the sync queue when the phone is online.
import * as cloud from '../../../Frontend/src/services/api/resumesApi.js';
import { deleteRecord, getAllRecords, getRecord, putRecord } from '../../../Frontend/src/services/offline/db.js';
import { cancelQueuedInterview, enqueueSyncOperation } from '../../../Frontend/src/services/offline/syncQueue.js';
import { GUEST_MODE_KEY, getStoredToken } from '../../../Frontend/src/utils/authStorage.js';
import questionBank from '../../../Frontend/src/assets/seed/questions.bank.en.json';

export const mockResumesApi = cloud.mockResumesApi;
export const realResumesApi = cloud.realResumesApi;

const LOCAL_PREFIX = 'local_resume_';
const BUILTIN_SKILLS = [
  'JavaScript', 'TypeScript', 'Python', 'Java', 'C++', 'C#', 'Node.js', 'React',
  'Angular', 'Vue', 'Express', 'MongoDB', 'SQL', 'PostgreSQL', 'MySQL', 'Redis',
  'Docker', 'Kubernetes', 'AWS', 'Azure', 'GCP', 'Git', 'Linux', 'REST', 'GraphQL',
  'HTML', 'CSS', 'Django', 'Spring', 'Flutter', 'Android', 'Machine Learning',
];

function assertResumeAccess() {
  if (localStorage.getItem(GUEST_MODE_KEY) === 'true' || !getStoredToken()) {
    const error = new Error('Sign in to upload and manage resumes.');
    error.code = 'RESUME_ACCOUNT_REQUIRED';
    throw error;
  }
}

function unreachable(error) {
  return error?.code === 'NETWORK_ERROR' || error?.code === 'REQUEST_TIMEOUT' || error?.status >= 500;
}

export function sectionChunks(text) {
  const headings = /(EDUCATION|SKILLS|TECHNICAL SKILLS|PROJECTS|EXPERIENCE|WORK EXPERIENCE|EMPLOYMENT|SUMMARY|CERTIFICATIONS)[\s:]*$/imu;
  const chunks = { education: [], skills: [], projects: [], experience: [] };
  let section = null;
  for (const line of String(text).split(/\r?\n/u).map((item) => item.trim()).filter(Boolean)) {
    const match = line.match(headings);
    if (match) {
      const heading = match[1].toUpperCase();
      if (heading.includes('EDUC')) section = 'education';
      else if (heading.includes('SKILL')) section = 'skills';
      else if (heading.includes('PROJECT')) section = 'projects';
      else if (heading.includes('EXPER')) section = 'experience';
      else section = null;
      continue;
    }
    if (section) {
      const item = line.replace(/^[-*•]\s*/u, '').trim();
      if (item && item.length < 300) chunks[section].push(item);
    }
  }
  return chunks;
}

function uniqueText(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = item.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 30);
}

async function pdfText(file) {
  const pdfjs = await import('../runtime/shims/pdfjs.js');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useSystemFonts: true, verbosity: 0 }).promise;
  const lines = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let line = '';
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        line += item.str;
        if (item.hasEOL) {
          lines.push(line);
          line = '';
        } else {
          line += ' ';
        }
      }
      if (line.trim()) lines.push(line);
      page.cleanup();
    }
  } finally {
    await pdf.destroy();
  }
  return lines.join('\n');
}

async function docxText(file) {
  const mammoth = await import('mammoth/mammoth.browser.js');
  const parsed = await (mammoth.default || mammoth).extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return parsed.value || '';
}

export async function extractResume(file) {
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  const empty = { education: [], skills: [], projects: [], experience: [] };
  if (extension === 'doc') return { extractedText: '', extracted: empty, extractionStatus: 'unsupported' };
  try {
    const text = extension === 'pdf' ? await pdfText(file) : extension === 'docx' ? await docxText(file) : '';
    if (!['pdf', 'docx'].includes(extension)) throw new Error('Unsupported resume type');
    const chunks = sectionChunks(text);
    const bankSkills = Array.isArray(questionBank) ? questionBank.map((question) => question.skill).filter(Boolean) : [];
    const candidates = [...new Set([...BUILTIN_SKILLS, ...bankSkills])];
    const lowerText = text.toLowerCase();
    const skills = uniqueText(candidates.filter((candidate) => {
      const escaped = String(candidate).toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'iu').test(lowerText);
    }).map(String));
    return {
      extractedText: text,
      extracted: {
        education: uniqueText(chunks.education),
        skills,
        projects: uniqueText(chunks.projects),
        experience: uniqueText(chunks.experience),
      },
      extractionStatus: text.trim() ? 'completed' : 'partial',
    };
  } catch {
    return { extractedText: '', extracted: empty, extractionStatus: 'failed' };
  }
}

function validateFile(file) {
  const extension = String(file?.name || '').split('.').pop().toLowerCase();
  if (!['pdf', 'docx', 'doc'].includes(extension)) {
    const error = new Error('Upload a PDF, DOCX, or DOC resume.');
    error.status = 415;
    throw error;
  }
}

async function saveOffline(file, onProgress) {
  validateFile(file);
  onProgress?.(10);
  const id = `${LOCAL_PREFIX}${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const parsed = await extractResume(file);
  onProgress?.(80);
  // Kept as bytes (not a Blob) so it survives storage on every WebView version.
  await putRecord('settings', { key: `resume-file:${id}`, bytes: await file.arrayBuffer(), name: file.name, type: file.type });
  const resume = {
    id,
    originalName: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
    ...parsed,
    createdAt: now,
    updatedAt: now,
    syncStatus: 'pending',
    localOnly: true,
  };
  await putRecord('resumes', resume);
  await enqueueSyncOperation('resumes.upload', { resumeId: id }, { localId: id, idempotencyKey: `resumes.upload:${id}` });
  onProgress?.(100);
  return resume;
}

async function localPending() {
  return (await getAllRecords('resumes')).filter((resume) => String(resume.id).startsWith(LOCAL_PREFIX));
}

export const resumesApi = {
  async upload(file, onProgress) {
    assertResumeAccess();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return saveOffline(file, onProgress);
    try {
      return await cloud.resumesApi.upload(file, onProgress);
    } catch (error) {
      if (!unreachable(error)) throw error;
      return saveOffline(file, onProgress);
    }
  },
  async list() {
    const items = await cloud.resumesApi.list();
    const pending = await localPending();
    const known = new Set(items.map((item) => item.id));
    return [...pending.filter((item) => !known.has(item.id)), ...items]
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  },
  async get(id) {
    if (String(id).startsWith(LOCAL_PREFIX)) {
      assertResumeAccess();
      const resume = await getRecord('resumes', id);
      if (resume) return resume;
      const error = new Error('Resume not found.');
      error.status = 404;
      throw error;
    }
    return cloud.resumesApi.get(id);
  },
  async remove(id) {
    if (String(id).startsWith(LOCAL_PREFIX)) {
      assertResumeAccess();
      await cancelQueuedInterview(id);
      await deleteRecord('resumes', id);
      await deleteRecord('settings', `resume-file:${id}`);
      return { id };
    }
    return cloud.resumesApi.remove(id);
  },
};
