import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { TOKEN_KEY } from '../../utils/authStorage';
import { apiClient } from '../api/client';
import { clearStore, getRecord, putRecord } from './db';
import { enqueueSyncOperation, getSyncQueue, processSyncQueue } from './syncQueue';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem(TOKEN_KEY, 'test-token');
  await Promise.all(['resumes', 'interviews', 'syncQueue', 'settings'].map(clearStore));
});

describe('resumes saved offline', () => {
  it('uploads the saved file, keeps the server copy, and maps the local ID for queued interviews', async () => {
    const localId = 'local_resume_abc';
    await putRecord('resumes', { id: localId, originalName: 'cv.pdf', extractionStatus: 'completed', createdAt: '2026-01-01T00:00:00.000Z' });
    await putRecord('settings', { key: `resume-file:${localId}`, bytes: new TextEncoder().encode('%PDF-1.4').buffer, type: 'application/pdf', name: 'cv.pdf' });
    let uploadedName = null;
    let uploadedText = null;
    let interviewResumeId;
    const post = apiClient.post.bind(apiClient);
    // Multipart bodies are checked directly (jsdom's Blob cannot cross into MSW's FormData).
    vi.spyOn(apiClient, 'post').mockImplementation(async (url, body, config) => {
      if (url !== '/resumes') return post(url, body, config);
      uploadedName = body.get('resume')?.name;
      uploadedText = await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(body.get('resume')); });
      return { data: { resume: { id: 'server-resume-1', originalName: 'cv.pdf', extractionStatus: 'complete' } }, status: 201 };
    });
    server.use(
      http.post('/api/interviews', async ({ request }) => {
        interviewResumeId = (await request.json()).resumeId;
        return HttpResponse.json({ success: true, data: { interview: { id: 'server-interview-1', status: 'draft' } } }, { status: 201 });
      }),
    );

    await enqueueSyncOperation('resumes.upload', { resumeId: localId }, { localId, idempotencyKey: `resumes.upload:${localId}` });
    await enqueueSyncOperation('interview.create', { interview: { duration: 5, questionCount: 5, category: 'technical', difficulty: 'beginner', language: 'en', mode: 'text', style: 'standard', resumeId: localId, clientId: 'c1' } }, { localId: 'local_interview_1', clientId: 'c1' });

    const result = await processSyncQueue({ force: true });
    expect((await getSyncQueue()).filter((entry) => entry.status !== 'synced').map((entry) => `${entry.type}: ${entry.lastError}`)).toEqual([]);
    expect(result.failed).toBe(0);
    expect(uploadedName).toBe('cv.pdf');
    expect(uploadedText).toBe('%PDF-1.4');
    expect(interviewResumeId).toBe('server-resume-1');
    expect(await getRecord('resumes', localId)).toBeUndefined();
    expect(await getRecord('resumes', 'server-resume-1')).toMatchObject({ originalName: 'cv.pdf' });
    expect(await getRecord('settings', `resume-file:${localId}`)).toBeUndefined();
    expect((await getSyncQueue()).every((entry) => entry.status === 'synced')).toBe(true);
  });

  it('drops a local resume ID that was never uploaded instead of sending an invalid ID', async () => {
    let body;
    server.use(http.post('/api/interviews', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ success: true, data: { interview: { id: 'server-interview-2', status: 'draft' } } }, { status: 201 });
    }));
    await enqueueSyncOperation('interview.create', { interview: { duration: 5, questionCount: 5, category: 'technical', difficulty: 'beginner', language: 'en', mode: 'text', style: 'standard', resumeId: 'local_resume_gone', clientId: 'c2' } }, { localId: 'local_interview_2', clientId: 'c2' });
    await processSyncQueue({ force: true });
    expect(body).toBeDefined();
    expect(body.resumeId).toBeUndefined();
  });
});
