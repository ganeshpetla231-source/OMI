// Cloud backup of coach PDFs on device (replaces project/server/cloudinarySync.js). Uploaded PDFs stay
// in the phone's storage and are marked pending; the sync engine uploads them to the OMI cloud API
// (which stores them in Cloudinary server-side) whenever the phone is online, even with the app
// closed. Credentials for Cloudinary never ship inside the APK.
import { requestBackgroundSync } from '../native/sync.js';
import * as vfs from '../node/vfs.js';
import { cloudOutboxPath } from '../coachCloudSync.js';

let syncHandler = null;

export function setCoachDocumentSyncHandler(handler) {
  syncHandler = handler;
}

export function createCloudinarySync() {
  function syncNow() {
    void requestBackgroundSync('coach-documents');
    return syncHandler ? Promise.resolve(syncHandler()).catch(() => undefined) : Promise.resolve();
  }
  return {
    start() {},
    async stop() {},
    syncNow,
    async queueDeletion(asset) {
      if (!asset?.id) return;
      await vfs.rm(cloudOutboxPath(asset.id), { force: true }).catch(() => undefined);
      const key = 'omi_cloud_document_deletions';
      let pending = [];
      try {
        pending = JSON.parse(localStorage.getItem(key) || '[]');
      } catch {
        pending = [];
      }
      if (asset.cloudinaryStatus === 'uploaded' && !pending.some((item) => item.id === asset.id)) {
        pending.push({ id: asset.id, ownerId: asset.ownerId });
        localStorage.setItem(key, JSON.stringify(pending));
      }
      syncNow();
    },
  };
}

export const cloudinarySync = createCloudinarySync();
