import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { AppError } from './errors.js';
import { config } from './env.js';
import { ollama as defaultOllama } from './ollama.js';
import { documentStorage as defaultDocumentStorage, interviewStorage as defaultInterviewStorage } from './storage.js';
import { documentProcessor as defaultDocumentProcessor } from './pdf-processing.js';
import { chunkPages, retrieveTopChunks } from './rag.js';
import { buildReport, evaluateInterviewAnswer, generateQuestion } from './interviews.js';
import { speech as defaultSpeech } from './speech.js';
import { createAIInterviewer } from './ai-interviewer.js';
import { createOwnerMiddleware, expireGuestCookie } from './owner.js';
import { speechStorage as defaultSpeechStorage } from './storage.js';
import { cloudinarySync as defaultCloudinarySync } from './cloudinarySync.js';

// Room for a 120–150 word answer (more tokens in Telugu and Hindi) plus its JSON wrapper.
// A shorter limit cut answers off in the middle and failed them as incomplete.
export const PDF_QA_TOKEN_LIMIT = 384;

function sendEvent(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const OUTPUT_LANGUAGES = { en: 'English', te: 'Telugu', hi: 'Hindi' };

function requestedLanguage(value) {
  const language = typeof value === 'string' ? value.trim().toLowerCase() : 'en';
  const aliases = { english: 'en', telugu: 'te', hindi: 'hi' };
  const code = aliases[language] || language;
  if (!Object.hasOwn(OUTPUT_LANGUAGES, code)) {
    throw new AppError(400, 'UNSUPPORTED_LANGUAGE', 'Choose English, Telugu, or Hindi.');
  }
  return code;
}

async function translateRetrievalQuery(ollama, question, language, ownerId, onFallback) {
  if (language === 'en') return question;
  const translated = await ollama.chat([
    {
      role: 'system',
      content: `Translate the user's question from ${OUTPUT_LANGUAGES[language]} into concise English for searching an English PDF. The question may use Latin transliteration; interpret it as ${OUTPUT_LANGUAGES[language]}. Return only the English translation, preserving technical terms and names.`
    },
    { role: 'user', content: question }
  ], {
    options: { temperature: 0, num_predict: 160 },
    think: false,
    ownerId,
    language,
    enforceLanguage: false,
    onFallback
  });
  if (typeof translated !== 'string' || !translated.trim()) {
    throw new AppError(502, 'QUERY_TRANSLATION_FAILED', 'The local model could not translate the PDF search question.');
  }
  return translated.trim();
}

async function translateInterviewContent(ollama, interview, language, onFallback) {
  const outputLanguage = OUTPUT_LANGUAGES[language];
  const feedbackShape = {
    type: 'object',
    properties: {
      good: { type: 'array', items: { type: 'string' } },
      missing: { type: 'array', items: { type: 'string' } },
      better_answer: { type: 'string' },
      next_question: { type: 'string' },
      covered_topics: { type: 'array', items: { type: 'string' } }
    },
    required: ['good', 'missing', 'better_answer', 'next_question', 'covered_topics'],
    additionalProperties: false
  };
  const questionArray = {
    type: 'array',
    items: { type: 'string' }
  };
  const turnShape = {
    type: 'object',
    properties: { question: { type: 'string' }, feedback: feedbackShape },
    required: ['question', 'feedback'],
    additionalProperties: false
  };
  const payload = {
    currentQuestion: interview.currentQuestion,
    pendingQuestion: interview.pendingTurn?.question || '',
    pendingSkipQuestion: interview.pendingSkip?.question || '',
    skippedQuestions: (interview.skippedQuestions || []).map((item) => item.question),
    turns: interview.turns.map((turn) => ({
      question: turn.question,
      feedback: {
        good: turn.feedback.good,
        missing: turn.feedback.missing,
        better_answer: turn.feedback.better_answer,
        next_question: turn.feedback.next_question || '',
        covered_topics: turn.feedback.covered_topics || []
      }
    }))
  };
  const format = {
    type: 'object',
    properties: {
      currentQuestion: { type: 'string' },
      pendingQuestion: { type: 'string' },
      pendingSkipQuestion: { type: 'string' },
      skippedQuestions: questionArray,
      turns: { type: 'array', items: turnShape }
    },
    required: ['currentQuestion', 'pendingQuestion', 'pendingSkipQuestion', 'skippedQuestions', 'turns'],
    additionalProperties: false
  };
  let translated;
  try {
    translated = JSON.parse(await ollama.chat([
      {
        role: 'system',
        content: `Translate every natural-language value to ${outputLanguage}, using its native script. Preserve JSON structure, scores, and booleans. Keep common technical terms in English. Do not translate names or code. Return only the required JSON object.`
      },
      { role: 'user', content: JSON.stringify(payload) }
    ], { format, options: { temperature: 0, num_predict: 2048 }, think: false, language, onFallback }));
  } catch (error) {
    throw new AppError(502, 'INTERVIEW_TRANSLATION_FAILED', `The local model could not switch this interview to ${outputLanguage}: ${error.message}`);
  }
  if (!translated || !Array.isArray(translated.turns) || translated.turns.length !== interview.turns.length
    || !Array.isArray(translated.skippedQuestions)
    || translated.skippedQuestions.length !== (interview.skippedQuestions || []).length) {
    throw new AppError(502, 'INTERVIEW_TRANSLATION_FAILED', 'The local model returned incomplete translated interview content.');
  }
  interview.currentQuestion = translated.currentQuestion;
  if (interview.pendingTurn) interview.pendingTurn.question = translated.pendingQuestion;
  if (interview.pendingSkip) interview.pendingSkip.question = translated.pendingSkipQuestion;
  interview.skippedQuestions = (interview.skippedQuestions || []).map((item, index) => ({
    ...item,
    question: translated.skippedQuestions[index]
  }));
  interview.turns = interview.turns.map((turn, index) => ({
    ...turn,
    question: translated.turns[index].question,
    feedback: { ...turn.feedback, ...translated.turns[index].feedback }
  }));
  interview.language = language;
  return interview;
}

function summarizeDocument(document) {
  return {
    id: document.id,
    name: document.name,
    pageCount: document.pageCount,
    uploadedAt: document.uploadedAt,
    chunkCount: document.chunkCount || 0,
    processedPages: document.processedPages ?? document.pageCount,
    status: document.status || 'ready',
    ready: document.ready ?? (!document.status || (document.chunkCount || 0) > 0),
    error: document.error || null
  };
}

async function removeUpload(filePath) {
  if (!filePath) return;
  try {
    await fsPromises.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function createApp({
  ollama = defaultOllama,
  documentStorage = defaultDocumentStorage,
  interviewStorage = defaultInterviewStorage,
  documentProcessor = defaultDocumentProcessor,
  speech = defaultSpeech,
  interviewer: interviewerOverride,
  uploadDirectory = path.join(config.dataDir, 'uploads'),
  speechUploadDirectory = path.join(config.dataDir, 'speech-uploads'),
  speechArchiveDirectory = path.join(config.dataDir, 'speech-archive'),
  speechStorage = defaultSpeechStorage,
  cloudinarySync = defaultCloudinarySync,
  guestSecretPath = path.join(config.dataDir, '.guest-cookie-secret'),
  backendAuthUrl = config.backendAuthUrl,
  fetchImpl = fetch,
  verifyToken,
  uploadLimitBytes = config.maxPdfMb * 1024 * 1024,
  speechUploadLimitBytes = config.maxSpeechSegmentMb * 1024 * 1024
} = {}) {
  const app = express();
  const interviewer = interviewerOverride || createAIInterviewer({ ollama, documentStorage, speech });
  app.locals.interviewer = interviewer;
  app.locals.speech = speech;
  app.use(express.json({ limit: '8mb' }));
  app.post('/api/guest/logout', (request, response) => {
    expireGuestCookie(request, response);
    response.status(204).end();
  });
  app.use('/api', createOwnerMiddleware({ backendAuthUrl, guestSecretPath, fetchImpl, verifyToken }));

  const receivePdf = multer({
    storage: multer.diskStorage({
      destination(_request, _file, callback) {
        fs.mkdir(uploadDirectory, { recursive: true }, (error) => callback(error, uploadDirectory));
      },
      filename(request, _file, callback) {
        callback(null, `${request.uploadId}.pdf`);
      }
    }),
    limits: { fileSize: uploadLimitBytes, files: 1 }
  }).single('pdf');

  function streamPdfUpload(request, response, next) {
    if (!request.is('multipart/form-data')) {
      next(new AppError(415, 'INVALID_UPLOAD', 'Upload a PDF file using the pdf form field.'));
      return;
    }
    request.uploadId = randomUUID();
    receivePdf(request, response, next);
  }

  const receiveSpeechAudio = multer({
    storage: multer.diskStorage({
      destination(_request, _file, callback) {
        fs.mkdir(speechUploadDirectory, { recursive: true }, (error) => callback(error, speechUploadDirectory));
      },
      filename(request, _file, callback) {
        callback(null, `${request.uploadId}.wav`);
      }
    }),
    limits: { fileSize: speechUploadLimitBytes, files: 1 },
    fileFilter(_request, file, callback) {
      if (!['audio/wav', 'audio/x-wav', 'audio/wave'].includes(file.mimetype)) {
        callback(new AppError(415, 'INVALID_AUDIO_FORMAT', 'Record or upload a WAV audio segment.'));
        return;
      }
      callback(null, true);
    }
  }).single('audio');

  function streamSpeechAudio(request, response, next) {
    if (!request.is('multipart/form-data')) {
      next(new AppError(415, 'INVALID_AUDIO_UPLOAD', 'Upload a WAV audio segment using the audio form field.'));
      return;
    }
    request.uploadId = randomUUID();
    receiveSpeechAudio(request, response, next);
  }

  app.get('/api/health', async (_request, response) => {
    try {
      const models = await ollama.listModels();
      response.json({
        ollama: 'online',
        interviewer: { available: typeof interviewer.stream === 'function' },
        chatModel: { name: ollama.chatModel, available: models.some((name) => name === ollama.chatModel || name === `${ollama.chatModel}:latest`) },
        embeddingModel: { name: ollama.embeddingModel, available: models.some((name) => name === ollama.embeddingModel || name === `${ollama.embeddingModel}:latest`) }
      });
    } catch (error) {
      response.json({
        ollama: 'offline',
        error: error.message,
        interviewer: { available: false },
        chatModel: { name: ollama.chatModel, available: false },
        embeddingModel: { name: ollama.embeddingModel, available: false }
      });
    }
  });

  app.get('/api/speech/health', async (_request, response) => {
    response.json({
      ...await speech.capabilities(),
      maxSegmentMb: config.maxSpeechSegmentMb
    });
  });

  app.post('/api/questions/generate', async (request, response) => {
    const body = request.body || {};
    const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
    const difficulty = typeof body.difficulty === 'string' ? body.difficulty.trim() : '';
    const language = requestedLanguage(body.language);
    const sourceText = typeof body.sourceText === 'string' ? body.sourceText.trim() : '';
    const previousAnswer = typeof body.previousAnswer === 'string' ? body.previousAnswer.trim() : '';
    const askedQuestions = body.askedQuestions ?? [];
    if (!topic || topic.length > 160 || !difficulty || difficulty.length > 40 || language.length > 40) {
      throw new AppError(400, 'INVALID_QUESTION_REQUEST', 'Provide a topic and difficulty for the local question generator.');
    }
    if (!Array.isArray(askedQuestions) || !askedQuestions.every((item) => (
      typeof item === 'string' && item.length <= 500
    ))) {
      throw new AppError(400, 'INVALID_QUESTION_HISTORY', 'The previous question list is invalid.');
    }
    if (sourceText.length > 5000 || previousAnswer.length > 5000) {
      throw new AppError(400, 'INVALID_QUESTION_CONTEXT', 'Question context must be 5,000 characters or fewer.');
    }
    const activityType = body.activityType === 'active-listening' ? 'active-listening' : '';
    let notice = '';
    const question = await generateQuestion(ollama, {
      topic,
      difficulty,
      language,
      sourceText,
      askedQuestions,
      previousAnswer,
      activityType,
      onFallback: (message) => { notice = message; }
    });
    response.json({ question, ...(notice ? { notice } : {}) });
  });

  app.post('/api/speech/transcribe', streamSpeechAudio, async (request, response) => {
    if (!request.file || request.file.size < 44) {
      await removeUpload(request.file?.path);
      throw new AppError(400, 'INVALID_AUDIO_UPLOAD', 'The recorded audio is empty or incomplete.');
    }
    let transcript;
    try {
      const handle = await fsPromises.open(request.file.path, 'r');
      let header;
      try {
        header = Buffer.alloc(12);
        const { bytesRead } = await handle.read(header, 0, header.length, 0);
        if (bytesRead !== header.length) {
          throw new AppError(400, 'INVALID_AUDIO_UPLOAD', 'The recorded WAV audio header is incomplete.');
        }
      } finally {
        await handle.close();
      }
      if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
        throw new AppError(415, 'INVALID_AUDIO_FORMAT', 'The recorded audio must be a valid WAV file.');
      }
      await fsPromises.mkdir(speechArchiveDirectory, { recursive: true });
      const archivedPath = path.join(speechArchiveDirectory, `${request.uploadId}.wav`);
      await fsPromises.copyFile(request.file.path, archivedPath);
      try {
        await speechStorage.save({
          id: request.uploadId,
          ownerId: request.ownerId,
          filePath: archivedPath,
          uploadedAt: new Date().toISOString(),
          cloudinaryStatus: 'pending'
        });
      } catch (error) {
        await removeUpload(archivedPath);
        throw error;
      }
      void cloudinarySync.syncNow();
      transcript = await speech.transcribe(request.file.path, {
        language: request.body?.language,
        prompt: request.body?.prompt
      });
    } finally {
      await removeUpload(request.file.path);
    }
    response.json({ transcript });
  });

  app.post('/api/speech/synthesize', async (request, response) => {
    const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
    if (!text || text.length > 2000) {
      throw new AppError(400, 'INVALID_SPEECH_TEXT', 'Provide text between 1 and 2,000 characters for local speech.');
    }
    const language = typeof request.body?.language === 'string' ? request.body.language : 'en';
    const audio = await speech.synthesize(text, { language });
    response.setHeader('content-type', 'audio/wav');
    response.setHeader('content-length', audio.length);
    response.send(audio);
  });

  app.post('/api/interviewer/synthesize', async (request, response) => {
    const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
    if (!text || text.length > 2000) {
      throw new AppError(400, 'INVALID_SPEECH_TEXT', 'Provide text between 1 and 2,000 characters for local speech.');
    }
    const language = requestedLanguage(request.body?.language);
    const audio = await speech.synthesizeWithLipSync(text, {
      language,
      ownerId: request.ownerId
    });
    response.json({ text, ...audio });
  });

  app.get('/api/interviewer/audio/:filename', async (request, response) => {
    const audioPath = speech.getLipSyncAudio?.(request.params.filename, request.ownerId);
    if (!audioPath) throw new AppError(404, 'AUDIO_NOT_FOUND', 'This local speech audio is unavailable or has expired.');
    response.set('cache-control', 'private, max-age=3600');
    response.type('audio/wav').send(await fsPromises.readFile(audioPath));
  });

  app.get('/api/interviewer/models', async (_request, response) => {
    response.json(await interviewer.listModels());
  });

  app.post('/api/interviewer/warmup', async (request, response, next) => {
    try {
      response.json(await interviewer.prepareModel(request.body?.model));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/interviewer/chat', async (request, response, next) => {
    try {
      await interviewer.stream(request.body || {}, response, request.ownerId);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/documents', async (_request, response) => {
    const documents = (await documentStorage.list(_request.ownerId))
      .filter((document) => document.ownerId === _request.ownerId);
    response.json(documents.map(summarizeDocument));
  });

  async function findOwnedDocument(id, ownerId, includeChunks = false) {
    const document = documentStorage.findMetadata
      ? await documentStorage.findMetadata(id, ownerId)
      : await documentStorage.find(id, ownerId);
    if (!document || document.ownerId !== ownerId) return null;
    return includeChunks && documentStorage.find
      ? documentStorage.find(id, ownerId)
      : document;
  }

  async function deleteDocument(id, ownerId) {
    const document = await findOwnedDocument(id, ownerId);
    if (!document) return null;
    await cloudinarySync.queueDeletion(document);
    await documentProcessor.cancel?.(id, ownerId);
    await removeUpload(path.join(uploadDirectory, `${id}.pdf`));
    if (typeof documentStorage.remove !== 'function') {
      throw new Error('Local document storage does not support deletion.');
    }
    const removed = await documentStorage.remove(id, ownerId);
    await cloudinarySync.queueDeletion(removed);
    return removed;
  }

  app.delete('/api/documents', async (request, response) => {
    const documents = (await documentStorage.list(request.ownerId))
      .filter((document) => document.ownerId === request.ownerId);
    let deleted = 0;
    for (const document of documents) {
      if (await deleteDocument(document.id, request.ownerId)) deleted += 1;
    }
    response.json({ deleted });
  });

  app.delete('/api/documents/:id', async (request, response) => {
    const document = await deleteDocument(request.params.id, request.ownerId);
    if (!document) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'That PDF is no longer in the local library.');
    response.json({ deleted: true });
  });

  app.post('/api/documents/upload', streamPdfUpload, async (request, response) => {
    if (!request.file || request.file.size === 0) {
      await removeUpload(request.file?.path);
      throw new AppError(400, 'EMPTY_UPLOAD', 'Choose a non-empty PDF file to upload.');
    }
    if (request.file.mimetype !== 'application/pdf'
      && path.extname(request.file.originalname).toLowerCase() !== '.pdf') {
      await removeUpload(request.file.path);
      throw new AppError(415, 'INVALID_UPLOAD', 'The selected file is not a PDF.');
    }

    const name = path.basename(request.file.originalname.replace(/\\/gu, '/'))
      .replace(/[\u0000-\u001f\u007f]/gu, '')
      .trim()
      .slice(0, 180) || 'uploaded.pdf';
    const document = {
      id: request.uploadId,
      ownerId: request.ownerId,
      name,
      uploadedAt: new Date().toISOString(),
      pageCount: 0,
      processedPages: 0,
      chunkCount: 0,
      totalTextCharacters: 0,
      pageFiles: true,
      ready: false,
      status: 'queued',
      error: null,
      cloudinaryStatus: 'pending',
      chunks: []
    };

    try {
      await documentStorage.save(document);
    } catch (error) {
      await removeUpload(request.file.path);
      throw error;
    }

    void documentProcessor.enqueue(document.id, request.ownerId).catch((error) => {
      console.error(`Could not queue PDF processing for ${document.id}:`, error);
    });
    void cloudinarySync.syncNow();
    response.status(202).json(summarizeDocument(document));
  });

  app.get('/api/documents/:id/processing', async (request, response) => {
    const document = await findOwnedDocument(request.params.id, request.ownerId);
    if (!document) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'That PDF is no longer in the local library.');
    response.json(summarizeDocument(document));
  });

  app.post('/api/documents', async (request, response) => {
    const { name, pages } = request.body || {};
    if (typeof name !== 'string' || !name.trim()) {
      throw new AppError(400, 'INVALID_DOCUMENT', 'Choose a PDF file to upload.');
    }
    if (!Array.isArray(pages) || pages.length === 0) {
      throw new AppError(400, 'EMPTY_PDF', 'No readable text was found in this PDF.');
    }
    if (pages.length > config.maxPdfPages) {
      throw new AppError(413, 'PDF_TOO_MANY_PAGES', `This PDF is too long. Maximum: ${config.maxPdfPages} pages.`);
    }
    const totalCharacters = pages.reduce((total, page) => total + (typeof page.text === 'string' ? page.text.length : 0), 0);
    if (totalCharacters > 5_000_000) {
      throw new AppError(413, 'PDF_TEXT_TOO_LARGE', 'Extracted PDF text is too large to store.');
    }

    const chunks = chunkPages(pages);
    if (chunks.length === 0) {
      throw new AppError(400, 'EMPTY_PDF', 'No readable text was found in this PDF.');
    }
    const embeddings = await ollama.embed(chunks.map((chunk) => chunk.text), { ownerId: request.ownerId });
    const document = {
      id: randomUUID(),
      ownerId: request.ownerId,
      name: name.trim().slice(0, 180),
      uploadedAt: new Date().toISOString(),
      pageCount: pages.length,
      chunkCount: chunks.length,
      chunks: chunks.map((chunk, index) => ({
        id: randomUUID(),
        ownerId: request.ownerId,
        text: chunk.text,
        pages: chunk.pages,
        embedding: embeddings[index]
      }))
    };
    await documentStorage.save(document);
    response.status(201).json({
      id: document.id,
      name: document.name,
      pageCount: document.pageCount,
      chunkCount: document.chunkCount,
      uploadedAt: document.uploadedAt
    });
  });

  app.post('/api/ask', async (request, response, next) => {
    const requestStarted = performance.now();
    try {
      const question = typeof request.body?.question === 'string' ? request.body.question.trim() : '';
      const documentId = typeof request.body?.documentId === 'string' ? request.body.documentId : '';
      const language = requestedLanguage(request.body?.language);
      const timings = {
        documentLoadMs: 0,
        queryTranslationMs: 0,
        queryEmbeddingMs: 0,
        retrievalMs: 0,
        modelAvailabilityMs: 0,
      };
      let fallbackNotice = '';
      if (!question || question.length > 2000) {
        throw new AppError(400, 'INVALID_QUESTION', 'Enter a question up to 2,000 characters.');
      }

      let document = null;
      let chunks = [];
      if (documentId) {
        let stageStarted = performance.now();
        document = await findOwnedDocument(documentId, request.ownerId, true);
        timings.documentLoadMs = Math.round(performance.now() - stageStarted);
        if (!document) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'That PDF is no longer in the local library.');
        stageStarted = performance.now();
        const retrievalQuestion = await translateRetrievalQuery(
          ollama,
          question,
          language,
          request.ownerId,
          (message) => { fallbackNotice = message; }
        );
        timings.queryTranslationMs = Math.round(performance.now() - stageStarted);
        stageStarted = performance.now();
        const [queryEmbedding] = await ollama.embed([retrievalQuestion], { ownerId: request.ownerId });
        timings.queryEmbeddingMs = Math.round(performance.now() - stageStarted);
        stageStarted = performance.now();
        chunks = retrieveTopChunks([document], queryEmbedding, 3);
        timings.retrievalMs = Math.round(performance.now() - stageStarted);
      }

      const relevantChunks = chunks.filter((chunk) => chunk.similarity >= 0.22).slice(0, 3);
      const hasPdfSupport = relevantChunks.length > 0;
      const context = hasPdfSupport
        ? relevantChunks
          .map((chunk) => `[PDF page${chunk.pages.length === 1 ? '' : 's'} ${chunk.pages.join(', ')}]\n${chunk.text.slice(0, 1200)}`)
          .join('\n\n')
        : '';
      const messages = document && hasPdfSupport
        ? [
            {
              role: 'system',
              content: `Use only the supplied PDF excerpts. Return a JSON object with one string field named "answer". Answer in ${OUTPUT_LANGUAGES[language]}, using its native script, in 120 words or fewer. Common technical terms may remain in English. Do not include analysis, reasoning, planning, or mention reviewing the excerpts. If the excerpts do not contain the answer, say the PDF does not contain enough information in the selected language. Do not add general knowledge, infer unsupported facts, repeat unrelated excerpts, or invent citations.`
            },
            { role: 'user', content: `Question (${OUTPUT_LANGUAGES[language]}): ${question}\n\nPDF excerpts:\n${context}` }
          ]
        : [
            {
              role: 'system',
              content: document
                ? `The selected PDF does not contain enough relevant information to answer the question. Say so plainly in ${OUTPUT_LANGUAGES[language]}, using its native script. Do not guess or add general knowledge.`
                : `Answer from general knowledge only in ${OUTPUT_LANGUAGES[language]}, using its native script, in 150 words or fewer. Use translated equivalents for these headings: Short answer, Steps, Example, General knowledge (may be wrong). Keep each part brief. Clearly say the answer may be wrong because it is not grounded in a provided PDF.`
            },
            { role: 'user', content: `Reply in ${OUTPUT_LANGUAGES[language]}. ${question}` }
          ];

      response.status(200);
      response.set({
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      });
      response.flushHeaders();
      if (fallbackNotice) sendEvent(response, 'notice', { text: fallbackNotice });
      if (document && !hasPdfSupport) {
        sendEvent(response, 'notice', { text: language === 'te'
          ? 'ఈ PDFలో ప్రశ్నకు సరిపడ సమాచారం లేదు.'
          : language === 'hi'
            ? 'इस PDF में प्रश्न का उत्तर देने के लिए पर्याप्त जानकारी नहीं है।'
            : 'This PDF does not contain enough relevant information to answer the question.' });
      }
      let stageStarted = performance.now();
      const modelTimings = await ollama.streamChat(
        messages,
        (token) => sendEvent(response, 'token', { text: token }),
        {
          options: { num_predict: PDF_QA_TOKEN_LIMIT },
          keepAlive: '30m',
          language,
          onFallback: (message) => sendEvent(response, 'notice', { text: message }),
          format: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
            additionalProperties: false
          },
          jsonField: 'answer'
        }
      );
      timings.modelGenerationMs = Math.round(performance.now() - stageStarted);
      if (modelTimings?.loadDurationNs) timings.modelLoadMs = Math.round(modelTimings.loadDurationNs / 1e6);
      if (modelTimings?.promptEvalDurationNs) timings.promptEvaluationMs = Math.round(modelTimings.promptEvalDurationNs / 1e6);
      if (modelTimings?.evalDurationNs) timings.tokenGenerationMs = Math.round(modelTimings.evalDurationNs / 1e6);
      if (modelTimings?.totalDurationNs) timings.ollamaTotalMs = Math.round(modelTimings.totalDurationNs / 1e6);
      const pages = hasPdfSupport ? [...new Set(relevantChunks.flatMap((chunk) => chunk.pages))].sort((a, b) => a - b) : [];
      timings.totalRequestMs = Math.round(performance.now() - requestStarted);
      console.info(`[pdf-qa-timing] ${JSON.stringify(timings)}`);
      sendEvent(response, 'timings', timings);
      sendEvent(response, 'sources', { pages, documentName: document?.name || null });
      sendEvent(response, 'done', {});
      response.end();
    } catch (error) {
      if (response.headersSent) {
        sendEvent(response, 'error', { message: error.message });
        response.end();
      } else {
        next(error);
      }
    }
  });

  app.get('/api/interviews', async (_request, response) => {
    const interviews = (await interviewStorage.list(_request.ownerId))
      .filter((interview) => interview.ownerId === _request.ownerId);
    response.json(interviews.map(({ id, topic, difficulty, language = 'en', turns, pendingTurn, pendingSkip, skippedQuestions, status, createdAt }) => ({
      id,
      topic,
      difficulty,
      language,
      completedQuestions: turns.length,
      skippedQuestions: (skippedQuestions || []).length,
      pendingAction: pendingTurn ? 'answer' : pendingSkip ? 'skip' : null,
      status,
      createdAt
    })).reverse());
  });

  app.post('/api/interviews', async (request, response) => {
    const topic = typeof request.body?.topic === 'string' ? request.body.topic.trim() : '';
    const difficulty = request.body?.difficulty;
    const language = requestedLanguage(request.body?.language);
    const documentId = typeof request.body?.documentId === 'string' ? request.body.documentId : '';
    if (!topic || topic.length > 160) {
      throw new AppError(400, 'INVALID_TOPIC', 'Enter a topic up to 160 characters.');
    }
    if (!['easy', 'medium', 'hard'].includes(difficulty)) {
      throw new AppError(400, 'INVALID_DIFFICULTY', 'Choose easy, medium, or hard difficulty.');
    }
    if (request.body?.questionCount !== undefined) {
      throw new AppError(400, 'FIXED_QUESTION_COUNT_REMOVED', 'Interview sessions have no question limit. Remove questionCount and end the session when you are ready.');
    }

    let sourceText = '';
    let sourcePages = [];
    if (documentId) {
      const document = await findOwnedDocument(documentId, request.ownerId, true);
      if (!document) throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'That PDF is no longer in the local library.');
      const [topicEmbedding] = await ollama.embed([topic], { ownerId: request.ownerId });
      const relevant = retrieveTopChunks([document], topicEmbedding, 5).filter((chunk) => chunk.similarity >= 0.22);
      if (relevant.length === 0) {
        throw new AppError(422, 'TOPIC_NOT_IN_PDF', 'The selected PDF has no relevant content for this topic. Choose a related topic or start without a PDF.');
      }
      sourceText = relevant.map((chunk) => `[PDF page${chunk.pages.length === 1 ? '' : 's'} ${chunk.pages.join(', ')}]\n${chunk.text}`).join('\n\n');
      sourcePages = [...new Set(relevant.flatMap((chunk) => chunk.pages))].sort((a, b) => a - b);
    }

    let notice = '';
    const question = await generateQuestion(ollama, {
      topic, difficulty, language, sourceText,
      onFallback: (message) => { notice = message; }
    });
    const interview = {
      id: randomUUID(),
      ownerId: request.ownerId,
      topic,
      difficulty,
      language,
      questionIndex: 1,
      round: 1,
      coverageComplete: false,
      coveredTopics: [],
      currentQuestion: question,
      status: 'active',
      createdAt: new Date().toISOString(),
      completedAt: null,
      sourceText,
      sourcePages,
      turns: []
    };
    await interviewStorage.save(interview);
    response.status(201).json({
      id: interview.id,
      topic: interview.topic,
      difficulty: interview.difficulty,
      language: interview.language || 'en',
      questionIndex: interview.questionIndex,
      round: interview.round,
      currentQuestion: interview.currentQuestion,
      status: interview.status,
      sourcePages,
      ...(notice ? { notice } : {})
    });
  });

  app.post('/api/interviews/:id/answer', async (request, response) => {
    const interview = await interviewStorage.find(request.params.id, request.ownerId);
    if (!interview || interview.ownerId !== request.ownerId) throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
    const answer = typeof request.body?.answer === 'string' ? request.body.answer.trim() : '';
    if (!answer || answer.length > 5000) {
      throw new AppError(400, 'INVALID_ANSWER', 'Enter an answer up to 5,000 characters.');
    }
    if (interview.pendingSkip) {
      throw new AppError(409, 'SKIP_PENDING', 'Resume the saved skip before answering this question.');
    }

    const requestedIndex = request.body?.questionIndex === undefined
      ? interview.questionIndex
      : Number(request.body.questionIndex);
    if (!Number.isSafeInteger(requestedIndex) || requestedIndex < 1) {
      throw new AppError(400, 'INVALID_QUESTION_INDEX', 'The submitted question number is invalid.');
    }

    let pendingTurn = interview.pendingTurn;
    if (pendingTurn) {
      if (requestedIndex !== pendingTurn.questionIndex || answer !== pendingTurn.answer) {
        throw new AppError(409, 'ANSWER_PENDING', 'A saved answer is waiting for feedback. Resume that answer before changing it.');
      }
    } else {
      const previousTurn = interview.turns.find((turn, index) => (
        (turn.questionIndex || index + 1) === requestedIndex
      ));
      if (previousTurn) {
        if (previousTurn.answer !== answer) {
          throw new AppError(409, 'QUESTION_ALREADY_ANSWERED', 'That question has already been answered.');
        }
        const finished = interview.status === 'completed';
        return response.json({
          feedback: previousTurn.feedback,
          responseTimeMs: previousTurn.responseTimeMs ?? null,
          answeredQuestionIndex: requestedIndex,
          nextQuestionIndex: finished ? null : interview.questionIndex,
          totalQuestions: null,
          nextQuestion: finished ? '' : interview.currentQuestion,
          finished,
          round: interview.round || 1,
          coverageComplete: Boolean(interview.coverageComplete),
          sourcePages: interview.sourcePages || []
        });
      }
      if (interview.status !== 'active') {
        throw new AppError(409, 'INTERVIEW_COMPLETE', 'This interview has ended.');
      }
      if (requestedIndex !== interview.questionIndex) {
        throw new AppError(409, 'QUESTION_CHANGED', 'The current interview question changed. Reopen the session before submitting.');
      }
      pendingTurn = {
        ownerId: request.ownerId,
        questionIndex: interview.questionIndex,
        question: interview.currentQuestion,
        answer,
        sourcePages: interview.sourcePages || [],
        savedAt: new Date().toISOString()
      };
      interview.pendingTurn = pendingTurn;
      await interviewStorage.save(interview);
    }

    const askedQuestions = [
      ...interview.turns.map((turn) => turn.question),
      pendingTurn.question
    ];
    const coveredTopics = interview.coveredTopics || [];
    const weakAreas = [...new Set(interview.turns
      .filter((turn) => turn.feedback.score < 7)
      .flatMap((turn) => turn.feedback.missing)
      .map((item) => item.trim())
      .filter(Boolean))];
    const responseStartedAt = performance.now();
    let notice = '';
    const feedback = await evaluateInterviewAnswer(ollama, {
      topic: interview.topic,
      difficulty: interview.difficulty,
      language: interview.language || 'en',
      question: pendingTurn.question,
      answer: pendingTurn.answer,
      sourceText: interview.sourceText,
      askedQuestions,
      coveredTopics,
      weakAreas,
      round: interview.round || 1,
      coverageComplete: Boolean(interview.coverageComplete),
      onFallback: (message) => { notice = message; }
    });
    const responseTimeMs = Math.max(0, Math.round(performance.now() - responseStartedAt));

    const wasCoverageComplete = Boolean(interview.coverageComplete);
    interview.coverageComplete = wasCoverageComplete || feedback.coverage_complete;
    if (!wasCoverageComplete && interview.coverageComplete) {
      interview.round = (interview.round || 1) + 1;
    }
    feedback.coverage_complete = interview.coverageComplete;
    interview.coveredTopics = [...new Set([
      ...coveredTopics,
      ...feedback.covered_topics.map((item) => item.trim())
    ])];
    interview.turns.push({
      ownerId: request.ownerId,
      questionIndex: pendingTurn.questionIndex,
      question: pendingTurn.question,
      answer: pendingTurn.answer,
      feedback,
      responseTimeMs,
      sourcePages: pendingTurn.sourcePages
    });
    delete interview.pendingTurn;
    interview.currentQuestion = feedback.next_question;
    interview.questionIndex = pendingTurn.questionIndex + 1;
    await interviewStorage.save(interview);
    response.json({
      feedback,
      responseTimeMs,
      answeredQuestionIndex: pendingTurn.questionIndex,
      nextQuestionIndex: interview.questionIndex,
      totalQuestions: null,
      nextQuestion: interview.currentQuestion,
      finished: false,
      round: interview.round,
      coverageComplete: interview.coverageComplete,
      sourcePages: interview.sourcePages || [],
      ...(notice ? { notice } : {})
    });
  });

  app.post('/api/interviews/:id/skip', async (request, response) => {
    const interview = await interviewStorage.find(request.params.id, request.ownerId);
    if (!interview || interview.ownerId !== request.ownerId) throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
    if (interview.pendingTurn) {
      throw new AppError(409, 'ANSWER_PENDING', 'Resume the saved answer before skipping this question.');
    }
    if (interview.status !== 'active') {
      throw new AppError(409, 'INTERVIEW_COMPLETE', 'This interview has ended.');
    }

    const requestedIndex = request.body?.questionIndex === undefined
      ? interview.questionIndex
      : Number(request.body.questionIndex);
    if (!Number.isSafeInteger(requestedIndex) || requestedIndex < 1) {
      throw new AppError(400, 'INVALID_QUESTION_INDEX', 'The submitted question number is invalid.');
    }

    let pendingSkip = interview.pendingSkip;
    if (pendingSkip) {
      if (requestedIndex !== pendingSkip.questionIndex) {
        throw new AppError(409, 'SKIP_PENDING', 'Resume the saved skip before changing questions.');
      }
    } else {
      const previousSkip = (interview.skippedQuestions || []).find((item) => item.questionIndex === requestedIndex);
      if (previousSkip) {
        return response.json({
          skippedQuestionIndex: requestedIndex,
          nextQuestionIndex: interview.questionIndex,
          nextQuestion: interview.currentQuestion,
          round: interview.round || 1
        });
      }
      if (requestedIndex !== interview.questionIndex) {
        throw new AppError(409, 'QUESTION_CHANGED', 'The current interview question changed. Reopen the session before skipping.');
      }
      pendingSkip = {
        ownerId: request.ownerId,
        questionIndex: interview.questionIndex,
        question: interview.currentQuestion,
        savedAt: new Date().toISOString()
      };
      interview.pendingSkip = pendingSkip;
      await interviewStorage.save(interview);
    }

    const skippedQuestions = interview.skippedQuestions || [];
    const askedQuestions = [
      ...interview.turns.map((turn) => turn.question),
      ...skippedQuestions.map((item) => item.question),
      pendingSkip.question
    ];
    const coveredTopics = interview.coveredTopics || [];
    const weakAreas = [...new Set(interview.turns
      .filter((turn) => turn.feedback.score < 7)
      .flatMap((turn) => turn.feedback.missing)
      .map((item) => item.trim())
      .filter(Boolean))];
    let notice = '';
    const nextQuestion = await generateQuestion(ollama, {
      topic: interview.topic,
      difficulty: interview.difficulty,
      language: interview.language || 'en',
      sourceText: interview.sourceText,
      askedQuestions,
      coveredTopics,
      weakAreas,
      round: interview.round || 1,
      coverageComplete: Boolean(interview.coverageComplete),
      onFallback: (message) => { notice = message; }
    });
    interview.skippedQuestions = [
      ...skippedQuestions,
      { ...pendingSkip, ownerId: request.ownerId, skippedAt: new Date().toISOString() }
    ];
    delete interview.pendingSkip;
    interview.questionIndex = pendingSkip.questionIndex + 1;
    interview.currentQuestion = nextQuestion;
    await interviewStorage.save(interview);
    response.json({
      skippedQuestionIndex: pendingSkip.questionIndex,
      nextQuestionIndex: interview.questionIndex,
      nextQuestion: interview.currentQuestion,
      round: interview.round || 1,
      ...(notice ? { notice } : {})
    });
  });

  app.post('/api/interviews/:id/end', async (request, response) => {
    const interview = await interviewStorage.find(request.params.id, request.ownerId);
    if (!interview || interview.ownerId !== request.ownerId) throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
    if (interview.pendingTurn || interview.pendingSkip) {
      throw new AppError(409, 'PENDING_INTERVIEW_ACTION', 'Resume the saved answer or skipped question before ending this interview.');
    }
    if (interview.status !== 'completed') {
      interview.status = 'completed';
      interview.completedAt = new Date().toISOString();
      interview.currentQuestion = '';
      await interviewStorage.save(interview);
    }
    response.json({ status: interview.status, report: buildReport(interview) });
  });

  app.get('/api/interviews/:id/report', async (request, response) => {
    const interview = await interviewStorage.find(request.params.id, request.ownerId);
    if (!interview || interview.ownerId !== request.ownerId) throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
    if (interview.status !== 'completed') {
      throw new AppError(409, 'INTERVIEW_IN_PROGRESS', 'Finish the interview before opening its report.');
    }
    response.json(buildReport(interview));
  });

  app.patch('/api/interviews/:id/language', async (request, response) => {
    const interview = await interviewStorage.find(request.params.id, request.ownerId);
    if (!interview || interview.ownerId !== request.ownerId) throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
    const language = requestedLanguage(request.body?.language);
    let notice = '';
    if ((interview.language || 'en') !== language) {
      await translateInterviewContent(ollama, interview, language, (message) => { notice = message; });
      await interviewStorage.save(interview);
    }
    response.json({
      id: interview.id,
      topic: interview.topic,
      difficulty: interview.difficulty,
      language: interview.language || 'en',
      questionIndex: interview.questionIndex,
      round: interview.round || 1,
      coverageComplete: Boolean(interview.coverageComplete),
      coveredTopics: interview.coveredTopics || [],
      currentQuestion: interview.currentQuestion,
      status: interview.status,
      sourcePages: interview.sourcePages || [],
      pendingTurn: interview.pendingTurn || null,
      pendingSkip: interview.pendingSkip || null,
      skippedQuestions: interview.skippedQuestions || [],
      turns: interview.turns,
      ...(notice ? { notice } : {})
    });
  });

  app.get('/api/interviews/:id', async (request, response) => {
    const interview = await interviewStorage.find(request.params.id, request.ownerId);
    if (!interview || interview.ownerId !== request.ownerId) throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
    response.json({
      id: interview.id,
      topic: interview.topic,
      difficulty: interview.difficulty,
      language: interview.language || 'en',
      questionIndex: interview.questionIndex,
      round: interview.round || 1,
      coverageComplete: Boolean(interview.coverageComplete),
      coveredTopics: interview.coveredTopics || [],
      currentQuestion: interview.currentQuestion,
      status: interview.status,
      sourcePages: interview.sourcePages || [],
      pendingTurn: interview.pendingTurn || null,
      pendingSkip: interview.pendingSkip || null,
      skippedQuestions: interview.skippedQuestions || [],
      turns: interview.turns
    });
  });

  app.use('/api', (_request, _response, next) => {
    next(new AppError(404, 'NOT_FOUND', 'API route not found.'));
  });

  if (fs.existsSync(config.clientBuildDir)) {
    app.use(express.static(config.clientBuildDir));
    app.get(/^(?!\/api\/).*/, (_request, response) => {
      response.sendFile(path.join(config.clientBuildDir, 'index.html'));
    });
  }

  app.use((error, request, response, _next) => {
    const isMulterError = error instanceof multer.MulterError;
    const isSpeechUpload = request.path === '/api/speech/transcribe';
    const status = isMulterError
      ? (error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
      : (error instanceof AppError ? error.status : (error.status || 500));
    const code = isMulterError
      ? (error.code === 'LIMIT_FILE_SIZE'
        ? (isSpeechUpload ? 'AUDIO_TOO_LARGE' : 'PDF_TOO_LARGE')
        : (isSpeechUpload ? 'INVALID_AUDIO_UPLOAD' : 'INVALID_UPLOAD'))
      : (error instanceof AppError ? error.code : 'INTERNAL_ERROR');
    const message = isMulterError
      ? (error.code === 'LIMIT_FILE_SIZE'
        ? (isSpeechUpload
          ? `This voice segment is too large. Maximum size is ${config.maxSpeechSegmentMb} MB.`
          : `This PDF is too large. Maximum file size is ${config.maxPdfMb} MB.`)
        : (isSpeechUpload
          ? 'Could not receive the WAV audio segment. Upload one audio file using the audio form field.'
          : 'Could not receive the PDF upload. Upload one PDF using the pdf form field.'))
      : (status === 500 ? 'Unexpected server error. Check the server log.' : error.message);
    if (status === 500) console.error(error);
    response.status(status).json({ error: { code, message } });
  });

  app.locals.documentProcessor = documentProcessor;
  return app;
}
