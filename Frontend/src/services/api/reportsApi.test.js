import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { TOKEN_KEY } from '../../utils/authStorage';
import { getSyncQueue, processSyncQueue } from '../offline/syncQueue';
import { putRecord } from '../offline/db';

vi.mock('./client', () => ({
  apiClient: { get: vi.fn(), delete: vi.fn() },
}));

describe('reportsApi', () => {
  let reportsApi;
  let saveLocalReport;
  let getLocalReport;
  let apiClient;

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubEnv('VITE_USE_MOCK', 'false');
    vi.resetModules();
    localStorage.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    ({ reportsApi } = await import('./reportsApi'));
    ({ saveLocalReport, getLocalReport } = await import('../offline/localInterviewStore'));
    ({ apiClient } = await import('./client'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('filters and paginates locally saved reports', async () => {
    await saveLocalReport({ id: 'report-a', interviewId: 'local-a', category: 'technical', createdAt: '2026-11-25T10:00:00Z', scores: { total: 80 } });
    await saveLocalReport({ id: 'report-b', interviewId: 'local-b', category: 'general', createdAt: '2026-11-24T10:00:00Z', scores: { total: 60 } });
    await saveLocalReport({ id: 'report-c', interviewId: 'local-c', category: 'technical', createdAt: '2026-11-20T10:00:00Z', scores: { total: 90 } });

    const result = await reportsApi.list({ category: 'technical', from: '2026-11-25', to: '2026-11-25', page: 1, limit: 5 });

    expect(result.items.map((report) => report.id)).toEqual(['report-a']);
    expect(result.pagination).toMatchObject({ total: 1, page: 1, pages: 1 });
    expect(result.offline).toBe(true);
  });

  it('zero-fills local weekly and monthly progress periods', async () => {
    await saveLocalReport({
      id: 'report-current',
      interviewId: 'local-current',
      createdAt: new Date().toISOString(),
      scores: { total: 82, content: 80, communication: 90 },
    });

    const weekly = await reportsApi.progress({ period: 'weekly' });
    const monthly = await reportsApi.progress({ period: 'monthly' });

    expect(weekly.points).toHaveLength(8);
    expect(monthly.points).toHaveLength(12);
    expect(weekly.points.at(-1)).toMatchObject({ total: 82, content: 80, communication: 90, interviews: 1 });
    expect(weekly.points.filter((point) => point.interviews === 0)).toHaveLength(7);
    expect(monthly.points.filter((point) => point.interviews === 0)).toHaveLength(11);
  });

  it('reads the PDF filename from the response Content-Disposition header', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    apiClient.get.mockResolvedValue({
      data: new Blob(['pdf']),
      headers: { 'content-disposition': "attachment; filename*=UTF-8''practice%20report.pdf" },
    });

    await expect(reportsApi.download('server-report')).resolves.toMatchObject({
      filename: 'practice report.pdf',
      offline: false,
    });
    expect(apiClient.get).toHaveBeenCalledWith('/reports/server-report/download', { responseType: 'blob' });
  });

  it('uses only contract pagination parameters and filters report summaries locally', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    apiClient.get.mockResolvedValue({
      data: {
        items: [
          {
            id: 'report-technical',
            interview: 'interview-technical',
            title: 'technical Interview - Software Engineer',
            createdAt: '2026-11-25T10:00:00Z',
            scores: { total: 80 },
          },
          {
            id: 'report-general',
            interview: 'interview-general',
            title: 'general Interview - Any role',
            createdAt: '2026-11-25T10:00:00Z',
            scores: { total: 70 },
          },
        ],
        pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
      },
      pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
    });

    const result = await reportsApi.list({
      category: 'technical',
      from: '2026-11-25',
      to: '2026-11-25',
      page: 1,
      limit: 5,
    });

    expect(apiClient.get).toHaveBeenCalledWith('/reports', { params: { page: 1, limit: 100 } });
    expect(result.items).toMatchObject([{ id: 'report-technical', interviewId: 'interview-technical', category: 'technical' }]);
    expect(result.pagination).toMatchObject({ page: 1, limit: 5, total: 1, totalPages: 1 });
  });

  it('caches online report details so they remain available offline', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    apiClient.get.mockResolvedValue({
      data: { report: { id: 'server-cached', interviewId: 'interview-cached', title: 'Cached report', scores: { total: 76 } } },
    });

    await reportsApi.get('server-cached');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

    await expect(reportsApi.get('server-cached')).resolves.toMatchObject({
      report: { id: 'server-cached', title: 'Cached report' },
      offline: true,
    });
  });

  it('fills missing periods in server progress responses with zero scores', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    const now = new Date();
    const currentPeriod = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    apiClient.get.mockResolvedValue({
      data: {
        period: 'month',
        data: [{
          period: currentPeriod,
          averageScore: 73,
          interviewCount: 1,
        }],
      },
    });

    const result = await reportsApi.progress({ period: 'monthly' });

    expect(apiClient.get).toHaveBeenCalledWith('/reports/progress', { params: { period: 'month' } });
    expect(result.points).toHaveLength(12);
    expect(result.points.at(-1)).toMatchObject({ total: 73, interviews: 1 });
    expect(result.points.filter((point) => point.interviews === 0)).toHaveLength(11);
  });

  it('maps report details to their interview ID before deleting the interview', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    apiClient.get.mockResolvedValue({
      data: { id: 'report-delete', interview: 'interview-delete', title: 'Interview report' },
    });
    apiClient.delete.mockResolvedValue({ data: null });

    await reportsApi.remove('report-delete');

    expect(apiClient.delete).toHaveBeenCalledWith('/interviews/interview-delete');
  });

  it('falls back to a saved local report when the server is unreachable', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    await saveLocalReport({ id: 'server-report', interviewId: 'server-interview', title: 'Saved report' });
    apiClient.get.mockRejectedValue(Object.assign(new Error('Network failed'), { code: 'NETWORK_ERROR' }));

    await expect(reportsApi.get('server-report')).resolves.toMatchObject({
      report: { id: 'server-report', title: 'Saved report' },
      offline: true,
    });
  });

  it('removes a local report and its saved interview data', async () => {
    await saveLocalReport({ id: 'local_report-delete', interviewId: 'local_delete', title: 'Delete me' });

    await reportsApi.remove('local_report-delete');

    await expect(getLocalReport('local_report-delete')).resolves.toBeUndefined();
  });

  it('keeps an offline report deletion hidden until its server tombstone syncs', async () => {
    localStorage.setItem(TOKEN_KEY, 'account-token');
    await saveLocalReport({
      id: 'report-offline-delete',
      interviewId: 'local_interview-delete',
      title: 'Deleted offline report',
    });
    await putRecord('settings', { key: 'interview-map:local_interview-delete', serverId: 'server-interview-delete' });
    const networkError = Object.assign(new Error('Local API unavailable'), { code: 'NETWORK_ERROR' });
    apiClient.delete.mockRejectedValue(networkError);

    await expect(reportsApi.remove('report-offline-delete')).resolves.toMatchObject({ offline: true });
    await expect(getLocalReport('report-offline-delete')).resolves.toBeUndefined();
    await expect(getSyncQueue()).resolves.toEqual([
      expect.objectContaining({ type: 'interview.remove', localId: 'server-interview-delete', status: 'pending' }),
    ]);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    apiClient.get.mockResolvedValue({
      data: { items: [{ id: 'report-offline-delete', interviewId: 'server-interview-delete', title: 'Deleted offline report' }] },
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    await expect(reportsApi.list()).resolves.toMatchObject({ items: [], pagination: { total: 0 } });

    apiClient.delete.mockResolvedValue({ data: null });
    await processSyncQueue();
    expect(apiClient.delete).toHaveBeenLastCalledWith('/interviews/server-interview-delete');
    await expect(getSyncQueue()).resolves.toEqual([
      expect.objectContaining({ type: 'interview.remove', status: 'synced' }),
    ]);
  });
});
