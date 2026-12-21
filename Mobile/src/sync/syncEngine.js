// One entry point that uploads everything the user created on the phone while offline: interviews,
// answers, reports, notes, resumes, profile and settings (the web app's own sync queue), plus Offline
// PDF Coach documents and recorded answers. Used by the open app and by the background worker.
import { getPendingSyncCount, processSyncQueue, retryFailedSync } from '../../../Frontend/src/services/offline/syncQueue.js';
import { getLocalSettings } from '../../../Frontend/src/services/offline/profileSettings.js';
import { pendingCoachUploads, syncCoachUploads } from '../runtime/coachCloudSync.js';
import { requestBackgroundSync } from '../runtime/native/sync.js';

let running = null;

export async function pendingCount() {
  const [queue, coach] = await Promise.all([
    getPendingSyncCount().catch(() => 0),
    pendingCoachUploads().catch(() => 0),
  ]);
  return queue + coach;
}

export function syncEverything({ force = false } = {}) {
  if (!running) {
    running = (async () => {
      const summary = { startedAt: new Date().toISOString(), queue: null, coach: null, errors: [] };
      if (!localStorage.getItem('talkready_token') || localStorage.getItem('talkready_guest_mode') === 'true') {
        summary.pending = 0;
        summary.skipped = 'not-signed-in';
        return summary;
      }
      const settings = await getLocalSettings().catch(() => ({}));
      if (settings.offline?.autoSync === false && !force) {
        summary.pending = await pendingCount();
        summary.skipped = 'auto-sync-off';
        return summary;
      }
      try {
        // Same order as the app's own reconnect handler: retry failed items, then keep going while
        // items that depended on earlier uploads become ready.
        let result = await retryFailedSync();
        for (let pass = 0; pass < 5 && result?.synced && result.pending; pass += 1) {
          result = await processSyncQueue({ force: true });
        }
        summary.queue = result;
      } catch (error) {
        summary.errors.push(`queue: ${error.message}`);
      }
      try {
        summary.coach = await syncCoachUploads();
      } catch (error) {
        summary.errors.push(`coach: ${error.message}`);
      }
      summary.pending = await pendingCount();
      summary.finishedAt = new Date().toISOString();
      return summary;
    })().finally(() => { running = null; });
  }
  return running;
}

/** Keeps a background job scheduled while anything is waiting to be uploaded. */
export async function scheduleIfPending(reason) {
  if (await pendingCount() > 0) await requestBackgroundSync(reason);
}
