import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './env.js';

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, file);
}

export function createDocumentStorage(file = path.join(config.dataDir, 'documents.json')) {
  const pageDataDirectory = path.join(path.dirname(file), 'document-pages');

  return {
    async list() {
      const data = await readJson(file, { documents: [] });
      return data.documents;
    },
    async findMetadata(id) {
      return (await this.list()).find((document) => document.id === id) || null;
    },
    async find(id) {
      const document = await this.findMetadata(id);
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
      const documents = await this.list();
      const next = documents.filter((item) => item.id !== document.id);
      const storedDocument = { ...document };
      if (storedDocument.pageFiles) delete storedDocument.chunks;
      next.push(storedDocument);
      await writeJson(file, { documents: next });
      return document;
    },
    async remove(id) {
      const documents = await this.list();
      const document = documents.find((item) => item.id === id);
      if (!document) return null;
      await fs.rm(path.join(pageDataDirectory, document.id), { recursive: true, force: true });
      await writeJson(file, { documents: documents.filter((item) => item.id !== id) });
      return document;
    },
    async savePageChunks(id, page, chunks) {
      if (!Number.isInteger(page) || page < 1 || !Array.isArray(chunks)) {
        throw new TypeError('Page chunk data is invalid.');
      }
      const directory = path.join(pageDataDirectory, id);
      await writeJson(path.join(directory, `page-${String(page).padStart(8, '0')}.json`), chunks);
    }
  };
}

export function createInterviewStorage(file = path.join(config.dataDir, 'interviews.json')) {
  return {
    async list() {
      const data = await readJson(file, { interviews: [] });
      return data.interviews;
    },
    async find(id) {
      return (await this.list()).find((interview) => interview.id === id) || null;
    },
    async save(interview) {
      const interviews = await this.list();
      const next = interviews.filter((item) => item.id !== interview.id);
      next.push(interview);
      await writeJson(file, { interviews: next });
      return interview;
    }
  };
}

export const documentStorage = createDocumentStorage();
export const interviewStorage = createInterviewStorage();
