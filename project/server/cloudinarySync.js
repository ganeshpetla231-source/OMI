import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { config } from './env.js';
import {
  cloudinaryDeletionStorage,
  documentStorage,
  speechStorage
} from './storage.js';

const require = createRequire(import.meta.url);
const { createCloudinaryStorage } = require('../../Backend/services/cloudinaryStorage.js');
const defaultCloudinaryStorage = createCloudinaryStorage(config.cloudinary);
const intervalMs = 30_000;

function fileExists(filePath) {
  return fs.access(filePath).then(() => true).catch((error) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

export function createCloudinarySync({
  cloudinaryStorage = defaultCloudinaryStorage,
  documents = documentStorage,
  speechAssets = speechStorage,
  deletions = cloudinaryDeletionStorage,
  uploadDirectory = path.join(config.dataDir, 'uploads')
} = {}) {
  let interval;
  let syncTask;
  let lastWarningAt = 0;

  function warnUnavailable() {
    if (Date.now() - lastWarningAt < intervalMs) return;
    lastWarningAt = Date.now();
    console.warn('[WARN] Cloudinary is unavailable; local files are safe and cloud backup will retry.');
  }

  async function deleteRemoteAsset(asset) {
    try {
      await cloudinaryStorage.deleteFile(asset);
      await deletions.remove(asset.publicId);
    } catch {
      warnUnavailable();
    }
  }

  function syncNow() {
    if (!cloudinaryStorage.configured) return Promise.resolve();
    if (syncTask) return syncTask;
    syncTask = (async () => {
      try {
        for (const deletion of await deletions.list()) {
          await deleteRemoteAsset(deletion);
        }

        const pendingDocuments = (await documents.list())
          .filter((item) => item.ownerId && (!item.cloudinaryStatus || item.cloudinaryStatus === 'pending'));
        for (const document of pendingDocuments) {
          const filePath = path.join(uploadDirectory, `${document.id}.pdf`);
          if (!await fileExists(filePath)) continue;
          try {
            const result = await cloudinaryStorage.uploadFile(filePath, {
              ownerId: document.ownerId,
              assetId: document.id,
              kind: 'offline-coach-pdf',
              resourceType: 'raw',
              extension: 'pdf'
            });
            const updated = await documents.updateCloudinary(document.id, document.ownerId, {
              cloudinaryStatus: 'uploaded',
              cloudinaryPublicId: result.publicId,
              cloudinaryResourceType: result.resourceType
            });
            if (!updated) {
              const orphan = { publicId: result.publicId, resourceType: result.resourceType };
              await deletions.save(orphan);
              await deleteRemoteAsset(orphan);
            }
          } catch {
            warnUnavailable();
          }
        }

        const pendingAudio = (await speechAssets.list())
          .filter((item) => item.ownerId && (!item.cloudinaryStatus || item.cloudinaryStatus === 'pending'));
        for (const asset of pendingAudio) {
          if (!await fileExists(asset.filePath)) continue;
          try {
            const result = await cloudinaryStorage.uploadFile(asset.filePath, {
              ownerId: asset.ownerId,
              assetId: asset.id,
              kind: 'interview-audio',
              resourceType: 'video'
            });
            const updated = await speechAssets.updateCloudinary(asset.id, asset.ownerId, {
              cloudinaryStatus: 'uploaded',
              cloudinaryPublicId: result.publicId,
              cloudinaryResourceType: result.resourceType
            });
            if (!updated) {
              const orphan = { publicId: result.publicId, resourceType: result.resourceType };
              await deletions.save(orphan);
              await deleteRemoteAsset(orphan);
            }
          } catch {
            warnUnavailable();
          }
        }
      } catch (error) {
        console.error('Cloudinary backup queue could not be processed:', error);
      }
    })().finally(() => {
      syncTask = undefined;
    });
    return syncTask;
  }

  function start() {
    if (interval || !cloudinaryStorage.configured) return;
    void syncNow();
    interval = setInterval(syncNow, intervalMs);
    interval.unref();
  }

  async function stop() {
    if (interval) clearInterval(interval);
    interval = undefined;
    if (syncTask) await syncTask;
  }

  async function queueDeletion(asset) {
    if (!asset?.cloudinaryPublicId || !asset?.cloudinaryResourceType) return;
    await deletions.save({
      publicId: asset.cloudinaryPublicId,
      resourceType: asset.cloudinaryResourceType
    });
    void syncNow();
  }

  return { start, stop, syncNow, queueDeletion };
}

export const cloudinarySync = createCloudinarySync();
