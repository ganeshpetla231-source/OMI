import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './env.js';

const fileWrites = new Map();

// On Windows a file that another reader, antivirus or the search indexer has open for a moment
// cannot be replaced or read: the call fails with EPERM, EACCES or EBUSY. Those locks clear within
// milliseconds, so such calls are retried briefly instead of failing PDF processing.
const TRANSIENT_FILE_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY']);
const FILE_RETRY_DELAYS_MS = [10, 25, 50, 100, 150, 250, 400, 600, 800, 1000];

export async function withFileRetry(operation, delays = FILE_RETRY_DELAYS_MS) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!TRANSIENT_FILE_ERRORS.has(error?.code) || attempt >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await withFileRetry(() => fs.readFile(file, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function updateJson(file, fallback, update) {
  const previous = fileWrites.get(file) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const data = await readJson(file, fallback);
    const { next, result } = await update(data);
    await writeJson(file, next);
    return result;
  });
  fileWrites.set(file, operation);
  try {
    return await operation;
  } finally {
    if (fileWrites.get(file) === operation) fileWrites.delete(file);
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    await withFileRetry(() => fs.rename(temporary, file));
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export function createDocumentStorage(file = path.join(config.dataDir, 'documents.json')) {
  const pageDataDirectory = path.join(path.dirname(file), 'document-pages');

  return {
    async list(ownerId) {
      const data = await readJson(file, { documents: [] });
      return ownerId === undefined
        ? data.documents
        : data.documents.filter((document) => document.ownerId === ownerId);
    },
    async findMetadata(id, ownerId) {
      return (await this.list(ownerId)).find((document) => document.id === id) || null;
    },
    async find(id, ownerId) {
      const document = await this.findMetadata(id, ownerId);
      if (!document || !document.pageFiles) return document;

      const directory = path.join(pageDataDirectory, document.id);
      let filenames;
      try {
        filenames = await fs.readdir(directory);
      } catch (error) {
        if (error.code === 'ENOENT' && Number(document.chunkCount || 0) === 0) {
          return { ...document, chunks: [] };
        }
        if (error.code === 'ENOENT') {
          throw new Error(`Stored page chunks are missing for document ${document.id}.`);
        }
        throw error;
      }

      const pageFiles = filenames
        .map((filename) => ({ filename, match: filename.match(/^page-(\d+)\.json$/u) }))
        .filter((entry) => entry.match)
        .sort((left, right) => Number(left.match[1]) - Number(right.match[1]));
      const chunks = [];
      for (const { filename } of pageFiles) {
        chunks.push(...await readJson(path.join(directory, filename), []));
      }
      if (chunks.length !== Number(document.chunkCount || 0)) {
        throw new Error(`Stored page chunks are incomplete for document ${document.id}.`);
      }
      return { ...document, chunks };
    },
    async save(document) {
      return updateJson(file, { documents: [] }, (data) => {
        const existing = data.documents.find((item) => item.id === document.id);
        if (existing && existing.ownerId !== document.ownerId) {
          throw new Error('A document with that ID belongs to another owner.');
        }
        const next = data.documents.filter((item) => item.id !== document.id);
        const storedDocument = { ...document };
        if (storedDocument.pageFiles) delete storedDocument.chunks;
        next.push(storedDocument);
        return { next: { documents: next }, result: document };
      });
    },
    async updateCloudinary(id, ownerId, cloudinary) {
      return updateJson(file, { documents: [] }, (data) => {
        const index = data.documents.findIndex((document) => document.id === id && document.ownerId === ownerId);
        if (index < 0) return { next: data, result: null };
        data.documents[index] = { ...data.documents[index], ...cloudinary };
        return { next: data, result: data.documents[index] };
      });
    },
    async remove(id, ownerId) {
      return updateJson(file, { documents: [] }, async (data) => {
        const document = data.documents.find((item) => item.id === id && item.ownerId === ownerId);
        if (!document) return { next: data, result: null };
        await fs.rm(path.join(pageDataDirectory, document.id), { recursive: true, force: true });
        return {
          next: { documents: data.documents.filter((item) => item.id !== id) },
          result: document
        };
      });
    },
    async savePageChunks(id, page, chunks, ownerId) {
      if (!Number.isInteger(page) || page < 1 || !Array.isArray(chunks)) {
        throw new TypeError('Page chunk data is invalid.');
      }
      const document = await this.findMetadata(id, ownerId);
      if (!document || chunks.some((chunk) => chunk.ownerId !== ownerId)) {
        throw new Error('Page chunks must belong to their owning document.');
      }
      const directory = path.join(pageDataDirectory, id);
      await writeJson(path.join(directory, `page-${String(page).padStart(8, '0')}.json`), chunks);
    }
  };
}

export function createSpeechStorage(file = path.join(config.dataDir, 'speech-assets.json')) {
  return {
    async list(ownerId) {
      const data = await readJson(file, { assets: [] });
      return ownerId === undefined
        ? data.assets
        : data.assets.filter((asset) => asset.ownerId === ownerId);
    },
    async save(asset) {
      return updateJson(file, { assets: [] }, (data) => {
        const existing = data.assets.find((item) => item.id === asset.id);
        if (existing && existing.ownerId !== asset.ownerId) {
          throw new Error('An audio asset with that ID belongs to another owner.');
        }
        const next = data.assets.filter((item) => item.id !== asset.id);
        next.push(asset);
        return { next: { assets: next }, result: asset };
      });
    },
    async updateCloudinary(id, ownerId, cloudinary) {
      return updateJson(file, { assets: [] }, (data) => {
        const index = data.assets.findIndex((asset) => asset.id === id && asset.ownerId === ownerId);
        if (index < 0) return { next: data, result: null };
        data.assets[index] = { ...data.assets[index], ...cloudinary };
        return { next: data, result: data.assets[index] };
      });
    }
  };
}

export function createCloudinaryDeletionStorage(file = path.join(config.dataDir, 'cloudinary-deletions.json')) {
  return {
    async list() {
      const data = await readJson(file, { deletions: [] });
      return data.deletions;
    },
    async save(deletion) {
      await updateJson(file, { deletions: [] }, (data) => {
        const next = data.deletions.filter((item) => item.publicId !== deletion.publicId);
        next.push(deletion);
        return { next: { deletions: next }, result: undefined };
      });
    },
    async remove(publicId) {
      await updateJson(file, { deletions: [] }, (data) => ({
        next: { deletions: data.deletions.filter((item) => item.publicId !== publicId) },
        result: undefined
      }));
    }
  };
}

export function createInterviewStorage(file = path.join(config.dataDir, 'interviews.json')) {
  return {
    async list(ownerId) {
      const data = await readJson(file, { interviews: [] });
      return ownerId === undefined
        ? data.interviews
        : data.interviews.filter((interview) => interview.ownerId === ownerId);
    },
    async find(id, ownerId) {
      return (await this.list(ownerId)).find((interview) => interview.id === id) || null;
    },
    async save(interview) {
      const interviews = await this.list();
      const existing = interviews.find((item) => item.id === interview.id);
      if (existing && existing.ownerId !== interview.ownerId) {
        throw new Error('An interview with that ID belongs to another owner.');
      }
      const next = interviews.filter((item) => item.id !== interview.id);
      next.push(interview);
      await writeJson(file, { interviews: next });
      return interview;
    }
  };
}

export const documentStorage = createDocumentStorage();
export const speechStorage = createSpeechStorage();
export const cloudinaryDeletionStorage = createCloudinaryDeletionStorage();
export const interviewStorage = createInterviewStorage();
