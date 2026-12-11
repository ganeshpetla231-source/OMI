import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp as createLocalApp } from '../server/app.js';
import { createDocumentStorage, createInterviewStorage, createSpeechStorage } from '../server/storage.js';

const TEST_TOKEN = 'app-test-token';
const TEST_OWNER_ID = 'test-owner';

function createApp(options = {}) {
  return createLocalApp({
    verifyToken: (token) => token === TEST_TOKEN ? TEST_OWNER_ID : null,
    ...options,
  });
}

async function withServer(app, run, cookieJar = { value: '' }) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, baseUrl);
    if (url.origin !== baseUrl) return originalFetch(input, options);
    const headers = new Headers(options.headers || {});
    if (!cookieJar.guestMode && !headers.has('authorization')) {
      headers.set('authorization', `Bearer ${cookieJar.token || TEST_TOKEN}`);
    }
    if (cookieJar.value && !headers.has('cookie')) headers.set('cookie', cookieJar.value);
    const response = await originalFetch(input, { ...options, headers });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookieJar.value = setCookie.split(';', 1)[0];
    return response;
  };
  try {
    await run(baseUrl);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('document upload embeds and stores page-aware chunks', async () => {
  const saved = [];
  const ollama = {
    chatModel: 'qwen3:4b',
    embeddingModel: 'nomic-embed-text',
    listModels: async () => ['qwen3:4b', 'nomic-embed-text:latest'],
    embed: async (texts) => texts.map((text) => [text.length, 1])
  };
  const documentStorage = {
    list: async () => saved,
    save: async (document) => saved.push(document)
  };

  await withServer(createApp({ ollama, documentStorage }), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'notes.pdf',
        pages: [{ page: 4, text: 'A practical interview answer with clear steps.' }]
      })
    });
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(result.pageCount, 1);
    assert.equal(result.chunkCount, 1);
    assert.deepEqual(saved[0].chunks[0].pages, [4]);
    assert.equal(saved[0].chunks[0].embedding[1], 1);
  });
});

test('accounts and guests cannot read or alter another owner PDFs or interviews', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-owner-isolation-test-'));
  const documentStorage = createDocumentStorage(path.join(root, 'documents.json'));
  const interviewStorage = createInterviewStorage(path.join(root, 'interviews.json'));
  const uploadDirectory = path.join(root, 'uploads');
  let embeddingCalls = 0;
  const options = {
    verifyToken: (token) => ({ 'account-a': 'owner-a', 'account-b': 'owner-b' })[token] || null,
    guestSecretPath: path.join(root, '.guest-cookie-secret'),
    uploadDirectory,
    documentProcessor: { enqueue: async () => {} },
    documentStorage,
    interviewStorage,
    ollama: {
      embed: async (texts) => {
        embeddingCalls += 1;
        return texts.map(() => [1, 0]);
      }
    }
  };
  const app = createApp(options);
  let documentId;
  let uploadedPdfId;
  const interviewId = 'interview-owned-by-a';

  try {
    await documentStorage.save({ id: 'legacy-ownerless-document', name: 'legacy.pdf' });
    await interviewStorage.save({
      id: 'legacy-ownerless-interview',
      topic: 'Legacy',
      turns: [],
      skippedQuestions: [],
      status: 'completed'
    });

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'private.pdf',
          ownerId: 'owner-b',
          pages: [{ page: 1, text: 'Confidential account A source material.' }]
        })
      });
      assert.equal(response.status, 201);
      documentId = (await response.json()).id;
      assert.equal((await documentStorage.find(documentId, 'owner-a')).ownerId, 'owner-a');

      const form = new FormData();
      form.append('pdf', new Blob(['%PDF-1.7 private upload'], { type: 'application/pdf' }), 'private-upload.pdf');
      const uploadResponse = await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: form });
      assert.equal(uploadResponse.status, 202);
      uploadedPdfId = (await uploadResponse.json()).id;
      assert.equal((await documentStorage.findMetadata(uploadedPdfId, 'owner-a')).ownerId, 'owner-a');

      await interviewStorage.save({
        id: interviewId,
        ownerId: 'owner-a',
        topic: 'Private interview',
        difficulty: 'easy',
        turns: [{ question: 'Private question', answer: 'Private answer' }],
        skippedQuestions: [],
        status: 'completed',
        createdAt: new Date().toISOString()
      });
    }, { value: '', token: 'account-a' });

    await withServer(app, async (baseUrl) => {
      assert.deepEqual(await (await fetch(`${baseUrl}/api/documents`)).json(), []);
      assert.deepEqual(await (await fetch(`${baseUrl}/api/interviews`)).json(), []);
      for (const url of [
        `/api/documents/${documentId}/processing`,
        `/api/documents/${uploadedPdfId}/processing`,
        `/api/interviews/${interviewId}`,
        `/api/interviews/${interviewId}/report`
      ]) {
        assert.equal((await fetch(`${baseUrl}${url}`)).status, 404);
      }
      assert.equal((await fetch(`${baseUrl}/api/documents/${documentId}`, { method: 'DELETE' })).status, 404);
      assert.equal((await fetch(`${baseUrl}/api/documents/${uploadedPdfId}`, { method: 'DELETE' })).status, 404);
      const askResponse = await fetch(`${baseUrl}/api/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'What does the PDF say?', documentId })
      });
      assert.equal(askResponse.status, 404);
      assert.equal(embeddingCalls, 1);
      assert.ok(await documentStorage.find(documentId, 'owner-a'));
      assert.ok(await documentStorage.findMetadata(uploadedPdfId, 'owner-a'));
      await fs.access(path.join(uploadDirectory, `${uploadedPdfId}.pdf`));
    }, { value: '', token: 'account-b' });

    const guestJar = { value: '', guestMode: true };
    await withServer(app, async (baseUrl) => {
      assert.deepEqual(await (await fetch(`${baseUrl}/api/documents`)).json(), []);
      assert.deepEqual(await (await fetch(`${baseUrl}/api/interviews`)).json(), []);
      assert.match(guestJar.value, /^omi_guest=/u);
    }, guestJar);

    const restartedApp = createApp(options);
    await withServer(restartedApp, async (baseUrl) => {
      const documents = await (await fetch(`${baseUrl}/api/documents`)).json();
      assert.deepEqual(documents.map((item) => item.id), [documentId, uploadedPdfId]);
      const interviews = await (await fetch(`${baseUrl}/api/interviews`)).json();
      assert.deepEqual(interviews.map((item) => item.id), [interviewId]);
    }, { value: '', token: 'account-a' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('empty PDFs return an explicit client error', async () => {
  const app = createApp({
    ollama: { chatModel: 'qwen3:4b', embeddingModel: 'nomic-embed-text' },
    documentStorage: { list: async () => [], save: async () => {} }
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'blank.pdf', pages: [{ page: 1, text: '   ' }] })
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'EMPTY_PDF');
  });
});

test('interviewer warmup prepares the explicitly selected local model', async () => {
  let preparedModel = '';
  const app = createApp({
    interviewer: {
      listModels: async () => ({ models: [], recommendedModel: null, fallbackModel: null, visionModel: null }),
      prepareModel: async (model) => {
        preparedModel = model;
        return { model };
      },
    },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/interviewer/warmup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3:4b' }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { model: 'qwen3:4b' });
    assert.equal(preparedModel, 'qwen3:4b');
  });
});

test('deleting a PDF removes its upload, metadata, and indexed page chunks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-document-delete-test-'));
  const uploadDirectory = path.join(root, 'uploads');
  const storage = createDocumentStorage(path.join(root, 'data', 'documents.json'));
  const id = 'document-to-delete';
  const uploadPath = path.join(uploadDirectory, `${id}.pdf`);
  const pagePath = path.join(root, 'data', 'document-pages', id, 'page-00000001.json');
  const document = { id, ownerId: TEST_OWNER_ID, name: 'notes.pdf', pageFiles: true, chunkCount: 1 };
  await fs.mkdir(uploadDirectory, { recursive: true });
  await fs.writeFile(uploadPath, '%PDF-1.7');
  await storage.save(document);
  await storage.savePageChunks(id, 1, [
    { id: 'chunk-1', ownerId: TEST_OWNER_ID, text: 'Local page text', pages: [1], embedding: [1, 0] }
  ], TEST_OWNER_ID);
  const app = createApp({
    documentStorage: storage,
    documentProcessor: { enqueue: async () => {} },
    uploadDirectory,
  });

  try {
    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/documents/${id}`, { method: 'DELETE' });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { deleted: true });
      assert.deepEqual(await storage.list(), []);
      await assert.rejects(fs.access(uploadPath), { code: 'ENOENT' });
      await assert.rejects(fs.access(pagePath), { code: 'ENOENT' });
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('delete all local PDFs removes every stored document', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-document-delete-all-test-'));
  const storage = createDocumentStorage(path.join(root, 'data', 'documents.json'));
  await storage.save({ id: 'first', ownerId: TEST_OWNER_ID, name: 'first.pdf' });
  await storage.save({ id: 'second', ownerId: TEST_OWNER_ID, name: 'second.pdf' });
  const app = createApp({
    documentStorage: storage,
    documentProcessor: { enqueue: async () => {} },
    uploadDirectory: path.join(root, 'uploads'),
  });

  try {
    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/documents`, { method: 'DELETE' });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { deleted: 2 });
      assert.deepEqual(await storage.list(), []);
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('multipart PDF uploads stream to disk and queue local processing', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-upload-test-'));
  const uploadDirectory = path.join(root, 'uploads');
  const saved = [];
  const queued = [];
  const app = createApp({
    documentStorage: {
      list: async () => saved,
      findMetadata: async (id) => saved.find((document) => document.id === id) || null,
      save: async (document) => saved.push(document)
    },
    documentProcessor: {
      enqueue: (id) => {
        queued.push(id);
        return Promise.resolve();
      }
    },
    uploadDirectory,
    uploadLimitBytes: 1024
  });

  try {
    await withServer(app, async (baseUrl) => {
      const form = new FormData();
      const bytes = Buffer.from('%PDF-1.7\nsample PDF bytes');
      form.append('pdf', new Blob([bytes], { type: 'application/pdf' }), 'notes.pdf');
      const response = await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: form });
      const result = await response.json();

      assert.equal(response.status, 202);
      assert.equal(result.name, 'notes.pdf');
      assert.equal(result.status, 'queued');
      assert.equal(saved.length, 1);
      assert.deepEqual(queued, [result.id]);
      assert.deepEqual(await fs.readFile(path.join(uploadDirectory, `${result.id}.pdf`)), bytes);
      const progressResponse = await fetch(`${baseUrl}/api/documents/${result.id}/processing`);
      const progress = await progressResponse.json();
      assert.equal(progressResponse.status, 200);
      assert.equal(progress.status, 'queued');
      assert.equal(progress.ready, false);
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('oversized streamed PDFs are rejected with an explicit size error', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-upload-limit-test-'));
  const app = createApp({
    documentStorage: { list: async () => [], save: async () => {} },
    documentProcessor: { enqueue: async () => {} },
    uploadDirectory: path.join(root, 'uploads'),
    uploadLimitBytes: 4
  });

  try {
    await withServer(app, async (baseUrl) => {
      const form = new FormData();
      form.append('pdf', new Blob([Buffer.from('%PDF-1.7')], { type: 'application/pdf' }), 'large.pdf');
      const response = await fetch(`${baseUrl}/api/documents/upload`, { method: 'POST', body: form });
      const result = await response.json();
      assert.equal(response.status, 413);
      assert.equal(result.error.code, 'PDF_TOO_LARGE');
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('local speech routes transcribe WAV uploads and return Piper WAV audio', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-speech-test-'));
  const speechUploadDirectory = path.join(root, 'speech-uploads');
  const speechArchiveDirectory = path.join(root, 'speech-archive');
  const speechStorage = createSpeechStorage(path.join(root, 'speech-assets.json'));
  const wav = Buffer.alloc(44);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36, 4);
  wav.write('WAVE', 8, 'ascii');
  const lipSyncFilename = '00000000-0000-0000-0000-000000000001.wav';
  const lipSyncPath = path.join(root, lipSyncFilename);
  await fs.writeFile(lipSyncPath, wav);
  let transcribeCalls = 0;
  let transcriptionOptions;
  let synthesizedText = '';
  let synthesisOptions;
  let lipSyncText = '';
  let lipSyncOptions;
  const app = createApp({
    verifyToken: (token) => ({
      [TEST_TOKEN]: TEST_OWNER_ID,
      'another-account': 'another-owner'
    })[token] || null,
    speech: {
      capabilities: async () => ({ transcription: true, synthesis: true, voices: { en: true, te: true, hi: false } }),
      transcribe: async (filePath, options) => {
        transcribeCalls += 1;
        transcriptionOptions = options;
        assert.equal((await fs.readFile(filePath)).toString('ascii', 0, 4), 'RIFF');
        return 'Local transcript';
      },
      synthesize: async (text, options) => {
        synthesizedText = text;
        synthesisOptions = options;
        return wav;
      },
      synthesizeWithLipSync: async (text, options) => {
        lipSyncText = text;
        lipSyncOptions = options;
        return {
          audioUrl: `/api/interviewer/audio/${lipSyncFilename}`,
          mouthCues: [{ start: 0, end: 0.2, value: 'A' }]
        };
      },
      getLipSyncAudio: (filename, ownerId) => (
        filename === lipSyncFilename && ownerId === TEST_OWNER_ID ? lipSyncPath : null
      )
    },
    documentStorage: { list: async () => [] },
    speechStorage,
    speechUploadDirectory,
    speechArchiveDirectory,
    speechUploadLimitBytes: 1024
  });

  try {
    await withServer(app, async (baseUrl) => {
      const healthResponse = await fetch(`${baseUrl}/api/speech/health`);
      assert.deepEqual(await healthResponse.json(), {
        transcription: true,
        synthesis: true,
        voices: { en: true, te: true, hi: false },
        maxSegmentMb: 100,
      });
      const form = new FormData();
      form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'voice.wav');
      form.append('language', 'English');
      form.append('prompt', 'JavaScript, array methods, for loop');
      const transcriptionResponse = await fetch(`${baseUrl}/api/speech/transcribe`, {
        method: 'POST',
        body: form
      });
      assert.equal(transcriptionResponse.status, 200);
      assert.deepEqual(await transcriptionResponse.json(), { transcript: 'Local transcript' });
      assert.equal(transcribeCalls, 1);
      assert.deepEqual(transcriptionOptions, {
        language: 'English',
        prompt: 'JavaScript, array methods, for loop'
      });
      assert.deepEqual(await fs.readdir(speechUploadDirectory), []);
      const archivedFiles = await fs.readdir(speechArchiveDirectory);
      assert.equal(archivedFiles.length, 1);
      assert.equal((await fs.readFile(path.join(speechArchiveDirectory, archivedFiles[0]))).toString('ascii', 0, 4), 'RIFF');
      const archivedAssets = await speechStorage.list(TEST_OWNER_ID);
      assert.equal(archivedAssets.length, 1);
      assert.equal(archivedAssets[0].cloudinaryStatus, 'pending');

      const invalidForm = new FormData();
      invalidForm.append('audio', new Blob([Buffer.alloc(44)], { type: 'audio/wav' }), 'bad.wav');
      const invalidResponse = await fetch(`${baseUrl}/api/speech/transcribe`, {
        method: 'POST',
        body: invalidForm
      });
      assert.equal(invalidResponse.status, 415);
      assert.equal((await invalidResponse.json()).error.code, 'INVALID_AUDIO_FORMAT');
      assert.equal(transcribeCalls, 1);

      const speechResponse = await fetch(`${baseUrl}/api/speech/synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'స్థానికంగా మాట్లాడండి.', language: 'te' })
      });
      assert.equal(speechResponse.status, 200);
      assert.equal(speechResponse.headers.get('content-type'), 'audio/wav');
      assert.deepEqual(Buffer.from(await speechResponse.arrayBuffer()), wav);
      assert.equal(synthesizedText, 'స్థానికంగా మాట్లాడండి.');
      assert.deepEqual(synthesisOptions, { language: 'te' });

      const lipSyncResponse = await fetch(`${baseUrl}/api/interviewer/synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Hello there.', language: 'en' })
      });
      assert.equal(lipSyncResponse.status, 200);
      assert.deepEqual(await lipSyncResponse.json(), {
        text: 'Hello there.',
        audioUrl: `/api/interviewer/audio/${lipSyncFilename}`,
        mouthCues: [{ start: 0, end: 0.2, value: 'A' }]
      });
      assert.equal(lipSyncText, 'Hello there.');
      assert.deepEqual(lipSyncOptions, { language: 'en', ownerId: TEST_OWNER_ID });
      const lipSyncAudio = await fetch(`${baseUrl}/api/interviewer/audio/${lipSyncFilename}`);
      assert.equal(lipSyncAudio.status, 200);
      assert.deepEqual(Buffer.from(await lipSyncAudio.arrayBuffer()), wav);
      const privateAudio = await fetch(`${baseUrl}/api/interviewer/audio/${lipSyncFilename}`, {
        headers: { authorization: 'Bearer another-account' }
      });
      assert.equal(privateAudio.status, 404);
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Q&A streams grounded text and the retrieved PDF page numbers', async () => {
  const document = {
    id: 'doc-1',
    ownerId: TEST_OWNER_ID,
    name: 'notes.pdf',
    chunks: [{ id: 'chunk-1', ownerId: TEST_OWNER_ID, text: 'Use examples to make an answer concrete.', pages: [3], embedding: [1, 0] }]
  };
  const streamedMessages = [];
  let streamOptions;
  const app = createApp({
    ollama: {
      chatModel: 'qwen3:4b',
      embeddingModel: 'nomic-embed-text',
      requireModel: async () => {},
      embed: async () => [[1, 0]],
      streamChat: async (messages, onToken, options) => {
        streamedMessages.push(messages);
        streamOptions = options;
        onToken('A concise answer.');
        return { loadDurationNs: 10_000_000, promptEvalDurationNs: 20_000_000, evalDurationNs: 30_000_000, totalDurationNs: 60_000_000 };
      }
    },
    documentStorage: {
      list: async () => [document],
      find: async (id) => id === document.id ? document : null
    }
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'How do I answer?', documentId: 'doc-1' })
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /event: token/);
    assert.match(body, /A concise answer/);
    assert.match(body, /"pages":\[3\]/);
    assert.match(body, /event: timings/u);
    assert.match(body, /"modelLoadMs":10/u);
    const { onFallback, ...streamOptionsWithoutHandler } = streamOptions;
    assert.equal(typeof onFallback, 'function');
    assert.deepEqual(streamOptionsWithoutHandler, {
      options: { num_predict: 384 },
      keepAlive: '30m',
      language: 'en',
      format: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
        additionalProperties: false
      },
      jsonField: 'answer'
    });
    assert.match(streamedMessages[0][1].content, /PDF page 3/);
    assert.match(streamedMessages[0][0].content, /Return a JSON object/u);
    assert.match(streamedMessages[0][0].content, /Do not include analysis, reasoning, planning/u);
    assert.match(streamedMessages[0][0].content, /Do not add general knowledge/u);
  });
});

test('Q&A without relevant PDF excerpts says the answer is not in the PDF', async () => {
  let prompt = '';
  const document = {
    id: 'doc-1',
    ownerId: TEST_OWNER_ID,
    name: 'notes.pdf',
    chunks: [{ id: 'chunk-1', ownerId: TEST_OWNER_ID, text: 'The service stores data in PostgreSQL.', pages: [3], embedding: [0, 1] }]
  };
  const app = createApp({
    ollama: {
      chatModel: 'qwen3:4b',
      embeddingModel: 'nomic-embed-text',
      requireModel: async () => {},
      embed: async () => [[1, 0]],
      streamChat: async (messages, onToken) => {
        prompt = messages[0].content;
        onToken('The PDF does not contain enough information.');
      }
    },
    documentStorage: { list: async () => [document], find: async () => document }
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'What color is the dashboard?', documentId: 'doc-1' })
    });
    const body = await response.text();
    assert.match(body, /event: notice/u);
    assert.match(body, /The PDF does not contain enough information/u);
    assert.match(prompt, /Do not guess or add general knowledge/u);
  });
});

test('Q&A without a PDF requests and labels general knowledge', async () => {
  let prompt = '';
  const app = createApp({
    ollama: {
      chatModel: 'qwen3:4b',
      embeddingModel: 'nomic-embed-text',
      requireModel: async () => {},
      streamChat: async (messages, onToken) => {
        prompt = messages[0].content;
        onToken('General answer.');
      }
    },
    documentStorage: { list: async () => [], find: async () => null }
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'What is STAR?' })
    });
    assert.match(await response.text(), /General answer/);
    assert.match(prompt, /may be wrong/i);
  });
});

test('local question generation passes story and previous-answer context to Ollama', async () => {
  let prompt = '';
  const app = createApp({
    ollama: {
      chat: async (messages) => {
        prompt = messages[1].content;
        return JSON.stringify({ question: "Which detail changed the team's plan?" });
      },
      embed: async (texts) => texts.map((text) => (text.includes('Which detail') ? [1, 0] : [0, 1])),
    },
    documentStorage: { list: async () => [] },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/questions/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        topic: 'Active listening',
        difficulty: 'beginner',
        language: 'en',
        activityType: 'active-listening',
        sourceText: 'A team changed its plan after a customer reported a delay.',
        previousAnswer: 'The customer said the delivery was late.',
        askedQuestions: ['What did the customer report?'],
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { question: "Which detail changed the team's plan?" });
    assert.match(prompt, /The customer said the delivery was late/u);
    assert.match(prompt, /A team changed its plan/u);
  });
});

test('unlimited interview tracks coverage, avoids repeats, and ends with a report', async () => {
  const saved = [];
  let answeredQuestions = 0;
  let latestEvaluationPrompt = '';
  const interviewStorage = {
    list: async () => saved,
    find: async (id) => saved.find((item) => item.id === id) || null,
    save: async (interview) => {
      const index = saved.findIndex((item) => item.id === interview.id);
      if (index < 0) saved.push(interview);
      else saved[index] = interview;
    }
  };
  const ollama = {
    chat: async (messages) => {
      if (messages[0].content.startsWith('Create exactly one')) {
        return JSON.stringify({ question: 'What is concept 1?' });
      }
      answeredQuestions += 1;
      latestEvaluationPrompt = messages[1].content;
      return JSON.stringify({
        score: 8,
        good: ['Clear explanation'],
        missing: [],
        better_answer: 'A clear answer with one concrete example.',
        next_question: `What is concept ${answeredQuestions + 1}?`,
        covered_topics: [`Concept ${answeredQuestions}`],
        coverage_complete: answeredQuestions >= 3
      });
    }
  };
  const app = createApp({
    ollama,
    documentStorage: { list: async () => [], find: async () => null },
    interviewStorage
  });

  await withServer(app, async (baseUrl) => {
    const startResponse = await fetch(`${baseUrl}/api/interviews`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topic: 'React', difficulty: 'medium', questionCount: 15 })
    });
    assert.equal(startResponse.status, 400);
    assert.equal((await startResponse.json()).error.code, 'FIXED_QUESTION_COUNT_REMOVED');

    const startUnlimitedResponse = await fetch(`${baseUrl}/api/interviews`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topic: 'React', difficulty: 'medium' })
    });
    const session = await startUnlimitedResponse.json();
    assert.equal(startUnlimitedResponse.status, 201);
    assert.equal(session.currentQuestion, 'What is concept 1?');
    assert.equal(session.round, 1);

    for (let index = 1; index <= 51; index += 1) {
        const answerResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answer: `Answer ${index}`, questionIndex: index })
        });
        const result = await answerResponse.json();
        assert.equal(answerResponse.status, 200);
        assert.ok(Number.isFinite(result.responseTimeMs));
        assert.ok(result.responseTimeMs >= 0);
        assert.equal(result.finished, false);
        assert.equal(result.nextQuestionIndex, index + 1);
        assert.equal(result.nextQuestion, `What is concept ${index + 1}?`);
        if (index === 1) {
          const duplicateResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/answer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ answer: 'Answer 1', questionIndex: 1 })
          });
          assert.equal(duplicateResponse.status, 200);
          assert.equal((await duplicateResponse.json()).nextQuestion, 'What is concept 2?');
          assert.equal(answeredQuestions, 1);
      }
    }

    assert.match(latestEvaluationPrompt, /Interview round: 2/u);
    assert.match(latestEvaluationPrompt, /CANDIDATE ANSWER \(judge this text only\)/u);
    assert.doesNotMatch(latestEvaluationPrompt, /Covered topics|Asked questions/u);
    assert.equal(saved[0].turns.length, 51);
    assert.equal(saved[0].round, 2);
    assert.equal(saved[0].coveredTopics.length, 51);
    assert.equal(saved[0].status, 'active');

    const restoredResponse = await fetch(`${baseUrl}/api/interviews/${session.id}`);
    const restored = await restoredResponse.json();
    assert.equal(restored.questionIndex, 52);
    assert.equal(restored.currentQuestion, 'What is concept 52?');
    assert.equal(restored.turns.length, 51);

    const reportBeforeEnd = await fetch(`${baseUrl}/api/interviews/${session.id}/report`);
    assert.equal(reportBeforeEnd.status, 409);

    const endResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/end`, { method: 'POST' });
    const ended = await endResponse.json();
    assert.equal(ended.status, 'completed');
    assert.equal(ended.report.questionCount, 51);

    const reportResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/report`);
    const report = await reportResponse.json();
    assert.equal(report.averageScore, 8);
    assert.deepEqual(report.weakTopics, []);
  });
});

test('submitted answers are saved before evaluation and can resume after a server restart', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omi-interview-resume-'));
  const storagePath = path.join(root, 'interviews.json');
  const firstStorage = createInterviewStorage(storagePath);
  const firstApp = createApp({
      ollama: {
        chat: async (messages) => (
          messages[0].content.startsWith('Create exactly one')
            ? JSON.stringify({ question: 'What does state do?' })
            : 'not valid JSON'
        )
      },
      documentStorage: { list: async () => [], find: async () => null },
      interviewStorage: firstStorage
  });

  try {
    let sessionId;
    const cookieJar = { value: '' };
    await withServer(firstApp, async (baseUrl) => {
      const startResponse = await fetch(`${baseUrl}/api/interviews`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topic: 'React', difficulty: 'easy' })
      }, cookieJar);
      const session = await startResponse.json();
      sessionId = session.id;
      const answerResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answer: 'State stores changing values.', questionIndex: 1 })
      });
      assert.equal(answerResponse.status, 502);
      assert.equal((await answerResponse.json()).error.code, 'INVALID_EVALUATION');
      assert.equal((await firstStorage.find(session.id)).pendingTurn.answer, 'State stores changing values.');
    });

    const restartedStorage = createInterviewStorage(storagePath);
    const restartedApp = createApp({
      ollama: {
        chat: async (messages) => (
          messages[0].content.startsWith('Create exactly one')
            ? JSON.stringify({ question: 'Unused question?' })
            : JSON.stringify({
              score: 8,
              good: ['Correctly identified state storage'],
              missing: [],
              better_answer: 'State stores values that change over time.',
              next_question: 'How does a setter update state?',
              covered_topics: ['State values'],
              coverage_complete: false
            })
        )
      },
      documentStorage: { list: async () => [], find: async () => null },
      interviewStorage: restartedStorage
    });
    await withServer(restartedApp, async (baseUrl) => {
      const restoredResponse = await fetch(`${baseUrl}/api/interviews/${sessionId}`);
      const restored = await restoredResponse.json();
      assert.equal(restored.pendingTurn.answer, 'State stores changing values.');
      const retryResponse = await fetch(`${baseUrl}/api/interviews/${sessionId}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          answer: restored.pendingTurn.answer,
          questionIndex: restored.pendingTurn.questionIndex
        })
      }, cookieJar);
      assert.equal(retryResponse.status, 200);
      const result = await retryResponse.json();
      assert.equal(result.nextQuestion, 'How does a setter update state?');
      const completedTurn = await restartedStorage.find(sessionId);
      assert.equal(completedTurn.turns.length, 1);
      assert.equal(completedTurn.pendingTurn, undefined);
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('skipping saves the question, generates a distinct next question, and is idempotent', async () => {
  const saved = [];
  let generated = 0;
  let skipPrompt = '';
  const interviewStorage = {
    list: async () => saved,
    find: async (id) => saved.find((item) => item.id === id) || null,
    save: async (interview) => {
      const index = saved.findIndex((item) => item.id === interview.id);
      if (index < 0) saved.push(interview);
      else saved[index] = interview;
    }
  };
  const app = createApp({
    ollama: {
      chat: async (messages) => {
        if (messages[0].content.startsWith('Create exactly one')) {
          generated += 1;
          skipPrompt = messages[1].content;
          return JSON.stringify({ question: `Question ${generated}?` });
        }
        return JSON.stringify({
          score: 8,
          good: ['Clear answer'],
          missing: [],
          better_answer: 'A clear answer.',
          next_question: 'A follow-up question?',
          covered_topics: ['Interview purpose'],
          coverage_complete: false
        });
      }
    },
    documentStorage: { list: async () => [], find: async () => null },
    interviewStorage
  });

  await withServer(app, async (baseUrl) => {
    const startResponse = await fetch(`${baseUrl}/api/interviews`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: 'Interview skills', difficulty: 'easy' })
    });
    const session = await startResponse.json();
    const skipResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/skip`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionIndex: 1 })
    });
    const result = await skipResponse.json();
    assert.equal(skipResponse.status, 200);
    assert.equal(result.nextQuestion, 'Question 2?');
    assert.match(skipPrompt, /Asked questions \(most recent 1\):\n- Question 1\?/u);
    assert.equal(saved[0].skippedQuestions.length, 1);
    assert.equal(saved[0].turns.length, 0);

    const duplicateResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/skip`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionIndex: 1 })
    });
    assert.equal(duplicateResponse.status, 200);
    assert.equal((await duplicateResponse.json()).nextQuestion, 'Question 2?');
    assert.equal(generated, 2);

    const endResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/end`, { method: 'POST' });
    assert.equal((await endResponse.json()).report.skippedQuestionCount, 1);
  });
});

test('text interviews include retrieved PDF page citations on start and feedback', async () => {
  const document = {
    id: 'doc-react',
    ownerId: TEST_OWNER_ID,
    name: 'react-notes.pdf',
    chunks: [{ id: 'chunk-react', ownerId: TEST_OWNER_ID, text: 'React hooks let function components manage state and effects.', pages: [7], embedding: [1, 0] }]
  };
  const saved = [];
  let questionPrompt = '';
  const interviewStorage = {
    list: async () => saved,
    find: async (id) => saved.find((item) => item.id === id) || null,
    save: async (interview) => {
      const index = saved.findIndex((item) => item.id === interview.id);
      if (index < 0) saved.push(interview);
      else saved[index] = interview;
    }
  };
  const app = createApp({
    ollama: {
      embed: async (texts) => texts.map((text) => (
        text.includes('How can a hook keep related state changes organized?') ? [0, 1] : [1, 0]
      )),
      chat: async (messages) => {
        if (messages[0].content.startsWith('Create exactly one')) {
          questionPrompt = messages[1].content;
          return JSON.stringify({ question: 'How do React hooks support function components?' });
        }
        return JSON.stringify({
          score: 8,
          good: ['You explained the role of hooks'],
          missing: ['Give a concrete example'],
          better_answer: 'Hooks let function components use state and effects; useState is one example.',
          next_question: 'How can a hook keep related state changes organized?',
          covered_topics: ['Function component hooks'],
          coverage_complete: false
        });
      }
    },
    documentStorage: {
      list: async () => [document],
      find: async (id) => id === document.id ? document : null
    },
    interviewStorage
  });

  await withServer(app, async (baseUrl) => {
    const startResponse = await fetch(`${baseUrl}/api/interviews`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        topic: 'React hooks',
        difficulty: 'easy',
        documentId: document.id
      })
    });
    const session = await startResponse.json();
    assert.equal(startResponse.status, 201);
    assert.deepEqual(session.sourcePages, [7]);
    assert.match(questionPrompt, /PDF page 7/u);

    const restoredResponse = await fetch(`${baseUrl}/api/interviews/${session.id}`);
    assert.deepEqual((await restoredResponse.json()).sourcePages, [7]);

    const answerResponse = await fetch(`${baseUrl}/api/interviews/${session.id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answer: 'Hooks provide state and effects to function components.' })
    });
    const result = await answerResponse.json();
    assert.equal(answerResponse.status, 200);
    assert.deepEqual(result.sourcePages, [7]);
    assert.deepEqual(saved[0].turns[0].sourcePages, [7]);
  });
});
