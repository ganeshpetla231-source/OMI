// Phone version of the status banner: working offline is normal for the app, so it is one slim line
// that only adds detail when something is waiting to upload or storage is low.
import { CloudOff, CloudUpload, HardDrive, RefreshCw } from 'lucide-react';
import { useOffline } from '../../../Frontend/src/hooks/useOffline';
import { useAuth } from '../../../Frontend/src/context/AuthContext';

export function OfflineBanner() {
  const { isOnline, isServerReachable, pendingCount, failedCount, syncing, storageWarning, syncNow } = useOffline();
  const { isGuest } = useAuth();
  const canSync = isOnline && isServerReachable && pendingCount > 0;
  if (!storageWarning && !pendingCount && (isGuest || (isOnline && isServerReachable))) return null;
  const Icon = storageWarning ? HardDrive : pendingCount ? CloudUpload : CloudOff;
  const text = storageWarning
    || (pendingCount
      ? `${pendingCount} change${pendingCount === 1 ? '' : 's'} saved on this phone · ${canSync ? 'ready to back up' : 'backs up when online'}`
      : 'Offline mode · everything works on this phone');
  return (
    <div role="status" className="omi-status-line">
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{text}</span>
      {canSync && (
        <button type="button" className="omi-status-action" disabled={syncing} onClick={() => { void syncNow({ retryFailed: failedCount > 0 }); }}>
          <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          Sync
        </button>
      )}
    </div>
  );
}
