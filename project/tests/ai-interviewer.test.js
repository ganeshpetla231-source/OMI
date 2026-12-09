import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CHAT_TOKEN_LIMITS, createAIInterviewer, adjustInterviewerDifficulty, detectInterviewerMode } from '../server/ai-interviewer.js';

class MockResponse extends EventEmitter {
  constructor() {
    super();
    this.body = '';
    this.writableEnded = false;
    this.destroyed = false;
  }

  status(code) {
    this.statusCode = code;
    return this;
  }

  set(headers) {
    this.headers = headers;
    return this;
  }

  flushHeaders() {}

  write(chunk) {
    this.body += chunk;
  }

  end() {
    this.writableEnded = true;
  }
}

test('interviewer intent and requested difficulty changes override the selected mode', () => {
  assert.equal(detectInterviewerMode('Teach me JavaScript', 'interview'), 'teach');
  assert.equal(detectInterviewerMode('Ask me questions on Node.js', 'friendly'), 'ask');
  assert.equal(detectInterviewerMode('I have a doubt about promises', 'interview'), 'doubt');
  assert.equal(detectInterviewerMode('నాకు Node.js నేర్పించు', 'interview'), 'teach');
  assert.equal(detectInterviewerMode('Node.js ప్రశ్నలు అడుగు', 'friendly'), 'ask');
  assert.equal(detectInterviewerMode('నాకు JavaScript గురించి సందేహం', 'interview'), 'doubt');
  assert.equal(adjustInterviewerDifficulty('medium', 'Make it easier'), 'easy');
  assert.equal(adjustInterviewerDifficulty('medium', 'Make it harder'), 'hard');
});

test('describing the selected mode does not switch the mode being described', () => {
  const selections = [
    ['interview', 'Interview'],
    ['teach', 'Teach / class'],
    ['friendly', 'Friendly conversation'],
    ['ask', 'Ask me questions'],
    ['doubt', 'Clear a doubt'],
  ];

  for (const [mode, label] of selections) {
    const prompt = `You are OMI 9999, the OMI interviewer. The user selected mode: "${label}". Briefly describe in English what this option means, what happens next, and what the user should do. Use the current settings: mode ${label}.`;
    assert.equal(detectInterviewerMode(prompt, mode), mode);
  }
});

test('model listing prefers the installed custom model and exposes an available fallback', async () => {
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => ['qwen3:4b', 'omi-qwen3-interview-finetuned:latest', 'qwen2.5:3b'] },
    interviewerModel: 'qwen3:4b',
    fallbackModel: 'qwen2.5:3b',
  });

  assert.deepEqual(await interviewer.listModels(), {
    models: ['qwen3:4b', 'omi-qwen3-interview-finetuned:latest', 'qwen2.5:3b'],
    recommendedModel: 'omi-qwen3-interview-finetuned:latest',
    fallbackModel: 'qwen2.5:3b',
    visionModel: null,
  });
});

test('Telugu interviewer requests use Gemma and retain the trained model as fallback', async () => {
  let streamOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['omi-qwen3-interview-finetuned:latest', 'gemma3:4b', 'qwen2.5:3b'],
      chat: async () => 'Ready',
      streamChat: async (messages, onToken, options) => {
        streamOptions = options;
        assert.match(messages[0].content, /Reply language: Telugu/u);
        onToken('తెలుగు సమాధానం.');
        return {};
      }
    },
    languageModels: {
      en: 'omi-qwen3-interview-finetuned:latest',
      te: 'gemma3:4b',
      hi: 'gemma3:4b'
    }
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Hello.',
    mode: 'friendly',
    language: 'Telugu',
    model: 'omi-qwen3-interview-finetuned:latest'
  }, response);

  assert.equal(streamOptions.model, 'gemma3:4b');
  assert.equal(streamOptions.language, 'te');
  assert.equal(streamOptions.fallbackModel, 'omi-qwen3-interview-finetuned:latest');
  assert.match(response.body, /తెలుగు సమాధానం/u);
  assert.match(response.body, /event: done/u);
});

test('missing Gemma falls back to the configured English interviewer model', async () => {
  let streamOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['omi-qwen3-interview-finetuned:latest'],
      chat: async () => 'Ready',
      streamChat: async (_messages, onToken, options) => {
        streamOptions = options;
        onToken('English fallback reply.');
        return {};
      }
    },
    languageModels: {
      en: 'omi-qwen3-interview-finetuned:latest',
      te: 'gemma3:4b',
      hi: 'gemma3:4b'
    }
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Hello.',
    mode: 'friendly',
    language: 'Telugu',
    model: 'omi-qwen3-interview-finetuned:latest'
  }, response);

  assert.equal(streamOptions.model, 'omi-qwen3-interview-finetuned:latest');
  assert.equal(streamOptions.language, 'en');
  assert.match(response.body, /gemma3:4b is unavailable; continuing with the English model/iu);
  assert.match(response.body, /English fallback reply/u);
});

test('video questions use an installed vision model and send one key frame to Ollama', async () => {
  let promptMessages;
  let selectedModel;
  let sentOptions;
  let releasedModels;
  let warmupCalls = 0;
  const interviewer = createAIInterviewer({
    ollama: {
      chatModel: 'qwen3:4b',
      embeddingModel: 'nomic-embed-text',
      listModels: async () => ['qwen3:4b', 'nomic-embed-text:latest', 'qwen2.5vl:3b'],
      unloadModels: async (models) => { releasedModels = models; },
      chat: async () => { warmupCalls += 1; return 'Ready'; },
      streamChat: async (messages, onToken, options) => {
        promptMessages = messages;
        selectedModel = options.model;
        sentOptions = options;
        onToken('A character is visible.');
      },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Interview me about this clip.',
    mode: 'interview',
    context: { videoFrames: ['AQID'] },
  }, response);

  assert.equal(selectedModel, 'qwen2.5vl:3b');
  assert.deepEqual(promptMessages.at(-1), {
    role: 'user',
    content: 'Interview me about this clip.',
    images: ['AQID'],
  });
  assert.equal(sentOptions.options.num_ctx, 8192);
  assert.deepEqual(releasedModels, ['qwen3:4b', 'nomic-embed-text:latest']);
  assert.equal(warmupCalls, 0);
  assert.match(promptMessages[0].content, /one representative frame sampled from a local video/u);
  assert.match(promptMessages[0].content, /not the full clip or its audio/u);
  assert.match(response.body, /event: done/u);
});

test('video requests allow extra time for vision-model image processing', async () => {
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen2.5vl:3b'],
      streamChat: async (_messages, onToken, { signal }) => {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            onToken('I can see the video frames.');
            resolve();
          }, 30);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          }, { once: true });
        });
      },
    },
    fallbackFirstTokenTimeoutMs: 10,
    videoFirstTokenTimeoutMs: 60,
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Describe this video.',
    mode: 'doubt',
    context: { videoFrames: ['AQID'] },
  }, response);

  assert.match(response.body, /I can see the video frames/u);
  assert.match(response.body, /event: done/u);
});

test('video questions report when no local vision model is installed', async () => {
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => ['qwen3:4b'] },
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Describe the scene.',
    mode: 'doubt',
    context: { videoFrames: ['AQID'] },
  }, response);

  assert.match(response.body, /"code":"VISION_MODEL_MISSING"/u);
});

test('streamed doubt responses include relevant selected PDF context and prior questions', async () => {
  let prompt = '';
  let sentOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      embed: async () => [[1, 0]],
      streamChat: async (messages, onToken, options) => {
        prompt = messages[0].content;
        sentOptions = options;
        onToken('A clear local answer.');
      },
    },
    documentStorage: {
      find: async () => ({
        id: 'pdf-1',
        name: 'study-notes.pdf',
        chunks: [{ id: 'chunk-1', text: 'Idempotent operations can be repeated safely.', pages: [4], embedding: [1, 0] }],
      }),
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Please define this concept simply.',
    mode: 'doubt',
    skill: 'API Design',
    role: 'Backend Developer',
    language: 'English',
    askedQuestions: ['What is an idempotent API?'],
    history: [{ role: 'user', content: 'I am studying API design.' }],
    context: { documentId: 'pdf-1', page: '/notes' },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.match(prompt, /Current mode: doubt/u);
  assert.match(prompt, /What is an idempotent API/u);
  assert.match(prompt, /study-notes\.pdf, page 4/u);
  assert.match(prompt, /Idempotent operations can be repeated safely/u);
  assert.equal(sentOptions.model, 'qwen3:4b');
  assert.equal(sentOptions.keepAlive, '30m');
  assert.match(response.body, /event: token/u);
  assert.match(response.body, /A clear local answer/u);
  assert.match(response.body, /event: done/u);
});

test('warms the selected installed model before streaming its first answer', async () => {
  const calls = [];
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b', 'qwen2.5:3b'],
      chat: async (_messages, { model }) => { calls.push(`warm:${model}`); return 'Ready'; },
      streamChat: async (_messages, onToken, { model }) => {
        calls.push(`stream:${model}`);
        onToken('Ready to help.');
      },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Hello',
    mode: 'doubt',
    model: 'qwen3:4b',
  }, response);

  assert.deepEqual(calls, ['warm:qwen3:4b', 'stream:qwen3:4b']);
  assert.doesNotMatch(response.body, /selected model was slow to start/u);
  assert.match(response.body, /event: done/u);
});

test('does not load interview question-bank embeddings for a regular teaching topic', async () => {
  let embeddingCalls = 0;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      embed: async () => { embeddingCalls += 1; return [[1, 0]]; },
      streamChat: async (_messages, onToken) => { onToken('Let us practice communication.'); },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Hello',
    mode: 'teach',
    skill: 'Communication',
  }, response);

  assert.equal(embeddingCalls, 0);
  assert.match(response.body, /event: done/u);
});

test('bounds prompt history and skips question-bank retrieval when answering a pending question', async () => {
  let embeddingCalls = 0;
  let promptMessages;
  let sentOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      embed: async () => { embeddingCalls += 1; return [[1, 0]]; },
      streamChat: async (messages, onToken, options) => {
        promptMessages = messages;
        sentOptions = options;
        onToken('That is a clear answer.');
      },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'I listen carefully and communicate my ideas clearly.',
    mode: 'ask',
    skill: 'Communication',
    history: Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `${'x'.repeat(1_000)}history-${index}${index === 19 ? '?' : ''}`,
    })),
    askedQuestions: Array.from({ length: 100 }, (_, index) => `Asked question ${index}`),
  }, response);

  const historyMessages = promptMessages.slice(1, -1);
  assert.equal(historyMessages.length, 4);
  assert.ok(historyMessages.every(({ content }) => content.length <= 300));
  assert.match(historyMessages[0].content, /history-16$/u);
  assert.match(historyMessages.at(-1).content, /history-19\?$/u);
  assert.match(promptMessages[0].content, /Asked question 99/u);
  assert.doesNotMatch(promptMessages[0].content, /Asked question 93/u);
  assert.equal(embeddingCalls, 0);
  assert.equal(sentOptions.options.num_predict, CHAT_TOKEN_LIMITS.short);
  assert.equal(CHAT_TOKEN_LIMITS.short, 96);
  assert.match(promptMessages[0].content, /under about 40 words/u);
  assert.equal(sentOptions.options.num_ctx, 4096);
  assert.match(response.body, /event: done/u);
});

test('a slow first token switches to the installed smaller model', async () => {
  const usedModels = [];
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b', 'qwen2.5:3b'],
      streamChat: async (_messages, onToken, { model, signal }) => {
        usedModels.push(model);
        if (model === 'qwen3:4b') {
          await new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        onToken('Fallback answer.');
        return { totalDurationNs: 10_000_000 };
      },
    },
    interviewerModel: 'qwen3:4b',
    fallbackModel: 'qwen2.5:3b',
    firstTokenTimeoutMs: 10,
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Explain this idea.', mode: 'doubt' }, response);

  assert.deepEqual(usedModels, ['qwen3:4b', 'qwen2.5:3b']);
  assert.match(response.body, /The selected model was slow to start/u);
  assert.match(response.body, /Fallback answer/u);
  assert.match(response.body, /"model":"qwen2\.5:3b"/u);
});

test('startup warmup retains the smaller fallback when the primary model is slow', async () => {
  const warmed = [];
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b', 'qwen2.5:3b'],
      chat: async (_messages, { model, signal }) => {
        warmed.push({ model, signal });
        if (model === 'qwen3:4b') throw new Error('warmup timed out');
        return 'Ready';
      },
    },
    interviewerModel: 'qwen3:4b',
    fallbackModel: 'qwen2.5:3b',
    firstTokenTimeoutMs: 10,
    fallbackFirstTokenTimeoutMs: 100,
  });

  assert.deepEqual(await interviewer.warmup(), { model: 'qwen2.5:3b', fallback: true, questionBankIndexed: false });
  assert.deepEqual(warmed.map(({ model }) => model), ['qwen3:4b', 'qwen2.5:3b']);
  assert.ok(warmed.every(({ signal }) => signal instanceof AbortSignal));
});

test('a stopped Ollama service produces a clear streamed error', async () => {
  const offlineError = new Error('Connection refused');
  offlineError.code = 'OLLAMA_OFFLINE';
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => { throw offlineError; } },
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'What is a closure?', mode: 'doubt' }, response);

  assert.match(response.body, /event: error/u);
  assert.match(response.body, /Ollama is not running/u);
});
