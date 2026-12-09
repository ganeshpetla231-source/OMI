import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createCloudinaryDeletionStorage,
  createDocumentStorage,
  createSpeechStorage
} from '../server/storage.js';
import { createCloudinarySync } from '../server/cloudinarySync.js';

test('Cloudinary sync keeps local assets, retries failures, and scopes uploads to their owner', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-cloudinary-test-'));
  const uploadDirectory = path.join(root, 'uploads');
  const archiveDirectory = path.join(root, 'speech-archive');
  const documentStorage = createDocumentStorage(path.join(root, 'documents.json'));
  const speechStorage = createSpeechStorage(path.join(root, 'speech-assets.json'));
  const deletionStorage = createCloudinaryDeletionStorage(path.join(root, 'deletions.json'));
  const pdfPath = path.join(uploadDirectory, 'pdf-id.pdf');
  const audioPath = path.join(archiveDirectory, 'audio-id.wav');
  const uploads = [];
  const deletions = [];
  let firstPdfAttempt = true;
  await fs.mkdir(uploadDirectory, { recursive: true });
  await fs.mkdir(archiveDirectory, { recursive: true });
  await fs.writeFile(pdfPath, '%PDF-local-copy');
  await fs.writeFile(audioPath, 'RIFF-local-copy');
  await documentStorage.save({
    id: 'pdf-id',
    ownerId: 'owner-a',
    name: 'resume.pdf',
    cloudinaryStatus: 'pending'
  });
  await speechStorage.save({
    id: 'audio-id',
    ownerId: 'owner-b',
    filePath: audioPath,
    cloudinaryStatus: 'pending'
  });
  const sync = createCloudinarySync({
    cloudinaryStorage: {
      configured: true,
      async uploadFile(filePath, options) {
        uploads.push({ filePath, ...options });
        if (options.kind === 'offline-coach-pdf' && firstPdfAttempt) {
          firstPdfAttempt = false;
          throw new Error('simulated outage');
        }
        return { publicId: `private/${options.assetId}`, resourceType: options.resourceType };
      },
      async deleteFile(asset) {
        deletions.push(asset);
      }
    },
    documents: documentStorage,
    speechAssets: speechStorage,
    deletions: deletionStorage,
    uploadDirectory
  });

  try {
    await sync.syncNow();
    assert.equal((await documentStorage.findMetadata('pdf-id', 'owner-a')).cloudinaryStatus, 'pending');
    assert.equal((await speechStorage.list('owner-b'))[0].cloudinaryStatus, 'uploaded');
    await sync.syncNow();
    assert.equal((await documentStorage.findMetadata('pdf-id', 'owner-a')).cloudinaryStatus, 'uploaded');
    assert.deepEqual(uploads.map(({ ownerId, kind }) => ({ ownerId, kind })), [
      { ownerId: 'owner-a', kind: 'offline-coach-pdf' },
      { ownerId: 'owner-b', kind: 'interview-audio' },
      { ownerId: 'owner-a', kind: 'offline-coach-pdf' }
    ]);
    await fs.access(pdfPath);
    await fs.access(audioPath);

    await sync.queueDeletion({
      cloudinaryPublicId: 'private/pdf-id',
      cloudinaryResourceType: 'raw'
    });
    await sync.syncNow();
    assert.deepEqual(deletions, [{ publicId: 'private/pdf-id', resourceType: 'raw' }]);
    assert.deepEqual(await deletionStorage.list(), []);
  } finally {
    await sync.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Cloudinary sync deletes a remote PDF if its local record is deleted during upload', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-cloudinary-delete-race-'));
  const uploadDirectory = path.join(root, 'uploads');
  const documentStorage = createDocumentStorage(path.join(root, 'documents.json'));
  const speechStorage = createSpeechStorage(path.join(root, 'speech-assets.json'));
  const deletionStorage = createCloudinaryDeletionStorage(path.join(root, 'deletions.json'));
  const pdfPath = path.join(uploadDirectory, 'pdf-id.pdf');
  const deletedAssets = [];
  await fs.mkdir(uploadDirectory, { recursive: true });
  await fs.writeFile(pdfPath, '%PDF-local-copy');
  await documentStorage.save({
    id: 'pdf-id',
    ownerId: 'owner-a',
    name: 'resume.pdf',
    cloudinaryStatus: 'pending'
  });
  const sync = createCloudinarySync({
    cloudinaryStorage: {
      configured: true,
      async uploadFile() {
        await documentStorage.remove('pdf-id', 'owner-a');
        return { publicId: 'private/pdf-id', resourceType: 'raw' };
      },
      async deleteFile(asset) {
        deletedAssets.push(asset);
      }
    },
    documents: documentStorage,
    speechAssets: speechStorage,
    deletions: deletionStorage,
    uploadDirectory
  });

  try {
    await sync.syncNow();
    assert.equal(await documentStorage.findMetadata('pdf-id', 'owner-a'), null);
    assert.deepEqual(deletedAssets, [{ publicId: 'private/pdf-id', resourceType: 'raw' }]);
    assert.deepEqual(await deletionStorage.list(), []);
    await fs.access(pdfPath);
  } finally {
    await sync.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
});
