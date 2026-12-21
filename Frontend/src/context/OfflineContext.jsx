import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/api/client';
import {
  getLastSyncAt,
  getPendingSyncCount,
  processSyncQueue,
  retryFailedSync,
} from '../services/offline/syncQueue';
import { getSyncQueue } from '../services/offline/syncQueue';
import { getStoredToken } from '../utils/authStorage';
import { getStorageStatus } from '../services/offline/db';
import { getLocalSettings } from '../services/offline/profileSettings';
import { useToast } from '../components/ui/Toast';
import { useTranslation } from './LanguageContext';
import { AuthContext } from './AuthContext';

const OfflineContext = createContext(null);

export function OfflineProvider({ children }) {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [isServerReachable, setIsServerReachable] = useState(false);
  const [serverError, setServerError] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [storageWarning, setStorageWarning] = useState(null);
  const activeSync = useRef(false);
  const toast = useToast();
  const { t } = useTranslation();
  const authToken = useContext(AuthContext)?.token || null;

  const refreshQueue = useCallback(async () => {
    const [count, entries, lastSync] = await Promise.all([
      getPendingSyncCount(),
      getSyncQueue(),
      getLastSyncAt(),
    ]);
    setPendingCount(count);
    setFailedCount(entries.filter((entry) => entry.status === 'failed').length);
    setLastSyncAt(lastSync);
  }, []);

  const checkServer = useCallback(async () => {
    if (!navigator.onLine) {
      setIsOnline(false);
      setIsServerReachable(false);
      setServerError(null);
      return false;
    }
    setIsOnline(true);
    try {
      await apiClient.get('/health', { timeout: 5000 });
      setIsServerReachable(true);
      setServerError(null);
      return true;
    } catch (error) {
      setIsServerReachable(false);
      setServerError(error.message);
      return false;
    }
  }, []);

  const syncNow = useCallback(async ({ retryFailed = false } = {}) => {
    if (activeSync.current) return null;
    activeSync.current = true;
    setSyncing(true);
    try {
      const result = retryFailed
        ? await retryFailedSync()
        : await processSyncQueue({ force: true });
      await refreshQueue();
      const storage = getStorageStatus();
      setStorageWarning(storage.warning);
      return result;
    } catch (error) {
      toast.error(`${t('offline.syncFailed')} ${error.message}`);
      return null;
    } finally {
      activeSync.current = false;
      setSyncing(false);
    }
  }, [refreshQueue, t, toast]);

  const drainQueue = useCallback(async ({ retryFailed = true } = {}) => {
    if (activeSync.current || !navigator.onLine || !getStoredToken()) return null;
    activeSync.current = true;
    try {
      const settings = await getLocalSettings();
      if (settings.offline?.autoSync === false) return null;
      if (!(await checkServer())) return null;
      setSyncing(true);
      let result = retryFailed
        ? await retryFailedSync()
        : await processSyncQueue({ force: true });
      for (let pass = 0; pass < 5 && result?.synced && result.pending; pass += 1) {
        result = await processSyncQueue({ force: true });
      }
      return result;
    } catch (error) {
      toast.error(`${t('offline.syncFailed')} ${error.message}`);
      return null;
    } finally {
      activeSync.current = false;
      setSyncing(false);
      try {
        await refreshQueue();
      } catch (error) {
        toast.error(`${t('offline.syncFailed')} ${error.message}`);
      }
    }
  }, [checkServer, refreshQueue, t, toast]);

  useEffect(() => {
    if (authToken) void drainQueue();
  }, [authToken, drainQueue]);

  useEffect(() => {
    let disposed = false;
    const initializeStorage = async () => {
      try {
        await navigator.storage?.persist?.();
        const estimate = await navigator.storage?.estimate?.();
        if (estimate?.quota && estimate.usage / estimate.quota >= 0.9) {
          setStorageWarning(t('offline.storageLow'));
        }
      } catch {
        setStorageWarning(t('offline.storageWarning'));
      }
      const status = getStorageStatus();
      if (status.warning) setStorageWarning(status.warning);
    };
    const startup = async () => {
      await initializeStorage();
      const reachable = await checkServer();
      await refreshQueue();
      let settings;
      try {
        settings = await getLocalSettings();
      } catch (error) {
        if (!disposed) toast.error(error.message || t('settings.loadError'));
        return;
      }
      if (!disposed && reachable && settings.offline?.autoSync !== false) {
        await drainQueue();
      }
    };
    void startup();

    const handleOnline = () => {
      setIsOnline(true);
      setIsServerReachable(false);
      setServerError(null);
      void startup();
    };
    const handleOffline = () => {
      setIsOnline(false);
      setIsServerReachable(false);
      setServerError(null);
    };
    const handleQueueChanged = () => { void refreshQueue(); };
    const handleStorageWarning = (event) => setStorageWarning(event.detail?.message || t('offline.storageWarning'));
    const handleSyncComplete = (event) => {
      void refreshQueue();
      if (event.detail?.synced) toast.success(t('offline.synced', { count: event.detail.synced }));
    };
    const healthInterval = window.setInterval(() => { void checkServer(); }, 30_000);
    const syncInterval = window.setInterval(() => {
      void drainQueue({ retryFailed: false });
    }, 60_000);
    let queueTimer = null;
    const handleQueueChangedSync = () => {
      window.clearTimeout(queueTimer);
      queueTimer = window.setTimeout(() => {
        void drainQueue({ retryFailed: false });
      }, 1500);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('talkready:sync-queue-changed', handleQueueChanged);
    window.addEventListener('talkready:sync-queue-changed', handleQueueChangedSync);
    window.addEventListener('talkready:storage-warning', handleStorageWarning);
    window.addEventListener('talkready:sync-complete', handleSyncComplete);
    return () => {
      disposed = true;
      window.clearInterval(healthInterval);
      window.clearInterval(syncInterval);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('talkready:sync-queue-changed', handleQueueChanged);
      window.removeEventListener('talkready:sync-queue-changed', handleQueueChangedSync);
      window.clearTimeout(queueTimer);
      window.removeEventListener('talkready:storage-warning', handleStorageWarning);
      window.removeEventListener('talkready:sync-complete', handleSyncComplete);
    };
  }, [checkServer, drainQueue, refreshQueue, t, toast]);

  const value = useMemo(() => ({
    isOnline,
    isServerReachable,
    serverError,
    pendingCount,
    failedCount,
    lastSyncAt,
    syncing,
    storageWarning,
    syncNow,
  }), [failedCount, isOnline, isServerReachable, lastSyncAt, pendingCount, serverError, storageWarning, syncing, syncNow]);

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline() {
  const context = useContext(OfflineContext);
  if (!context) throw new Error('useOffline must be used within OfflineProvider.');
  return context;
}
