import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  getLastSyncAt: vi.fn(),
  getLocalSettings: vi.fn(),
  getPendingSyncCount: vi.fn(),
  getStorageStatus: vi.fn(),
  getSyncQueue: vi.fn(),
  processSyncQueue: vi.fn(),
  retryFailedSync: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
  translate: vi.fn((key) => key),
}));

vi.mock('../services/api/client', () => ({
  apiClient: { get: mocks.apiGet },
  setUnauthorizedHandler: vi.fn(),
}));
vi.mock('./AuthContext', async () => {
  const { createContext } = await import('react');
  return { AuthContext: createContext(null) };
});
vi.mock('../services/offline/syncQueue', () => ({
  getLastSyncAt: mocks.getLastSyncAt,
  getPendingSyncCount: mocks.getPendingSyncCount,
  getSyncQueue: mocks.getSyncQueue,
  processSyncQueue: mocks.processSyncQueue,
  retryFailedSync: mocks.retryFailedSync,
}));
vi.mock('../services/offline/db', () => ({ getStorageStatus: mocks.getStorageStatus }));
vi.mock('../services/offline/profileSettings', () => ({ getLocalSettings: mocks.getLocalSettings }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('./LanguageContext', () => ({ useTranslation: () => ({ t: mocks.translate }) }));

import { AuthContext } from './AuthContext';
import { OfflineProvider } from './OfflineContext';
import { TOKEN_KEY } from '../utils/authStorage';

describe('OfflineProvider automatic sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    localStorage.clear();
    localStorage.setItem(TOKEN_KEY, 'stored-token');
    mocks.apiGet.mockResolvedValue({ data: {} });
    mocks.getLastSyncAt.mockResolvedValue(null);
    mocks.getLocalSettings.mockResolvedValue({ offline: { autoSync: true } });
    mocks.getPendingSyncCount.mockResolvedValue(0);
    mocks.getStorageStatus.mockReturnValue({ warning: null });
    mocks.getSyncQueue.mockResolvedValue([]);
    mocks.retryFailedSync.mockResolvedValue({ synced: 1, pending: 1, failed: 0 });
    mocks.processSyncQueue
      .mockResolvedValueOnce({ synced: 1, pending: 0, failed: 0 });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('drains queued data when an authentication token becomes available', async () => {
    const { rerender } = render(
      <AuthContext.Provider value={{ token: null }}>
        <OfflineProvider><span>ready</span></OfflineProvider>
      </AuthContext.Provider>,
    );
    expect(mocks.retryFailedSync).not.toHaveBeenCalled();

    rerender(
      <AuthContext.Provider value={{ token: 'signed-in-token' }}>
        <OfflineProvider><span>ready</span></OfflineProvider>
      </AuthContext.Provider>,
    );

    await waitFor(() => expect(mocks.retryFailedSync).toHaveBeenCalled());
    expect(mocks.processSyncQueue).toHaveBeenCalledWith({ force: true });
    expect(mocks.apiGet).toHaveBeenCalledWith('/health', { timeout: 5000 });
  });

  it('renders without an AuthProvider', async () => {
    localStorage.removeItem(TOKEN_KEY);
    render(<OfflineProvider><span>ready</span></OfflineProvider>);

    await waitFor(() => expect(mocks.apiGet).toHaveBeenCalledWith('/health', { timeout: 5000 }));
    expect(mocks.retryFailedSync).not.toHaveBeenCalled();
  });
});
