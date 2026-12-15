import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CHAT_TOKEN_LIMITS, createAIInterviewer as createInterviewer, adjustInterviewerDifficulty, detectInterviewerMode } from '../server/ai-interviewer.js';

function createAIInterviewer(options = {}) {
  const languageModels = options.languageModels || {
    en: options.interviewerModel || 'qwen3:4b',
    te: 'gemma3:4b',
    hi: 'gemma3:4b'
  };
  return createInterviewer({ ...options, languageModels });
}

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

test('model listing recommends the configured fixed model without exposing a fallback', async () => {
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => ['qwen3:4b', 'omi-qwen3-interview-finetuned:latest', 'qwen2.5:3b'] },
    languageModels: { en: 'omi-qwen3-interview-finetuned:latest', te: 'gemma3:4b', hi: 'gemma3:4b' },
  });

  assert.deepEqual(await interviewer.listModels(), {
    models: ['qwen3:4b', 'omi-qwen3-interview-finetuned:latest', 'qwen2.5:3b'],
    recommendedModel: 'omi-qwen3-interview-finetuned:latest',
    fallbackModel: null,
    visionModel: null,
  });
});

test('startup warms each distinct configured native-language model', async () => {
  const warmed = [];
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b', 'gemma3:4b'],
      chat: async (_messages, { model }) => {
        warmed.push(model);
        return 'Ready';
      }
    },
    interviewerModel: 'qwen3:4b',
    languageModels: { en: 'qwen3:4b', te: 'gemma3:4b', hi: 'gemma3:4b' }
  });

  const result = await interviewer.warmup();

  assert.deepEqual(warmed, ['qwen3:4b', 'gemma3:4b']);
  assert.deepEqual(result, {
    model: 'qwen3:4b',
    models: ['qwen3:4b', 'gemma3:4b'],
    questionBankIndexed: false
  });
});

test('Ask Omi uses only the fixed Telugu model regardless of the requested model', async () => {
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
  assert.equal(streamOptions.allowFallback, false);
  assert.equal(streamOptions.keepAlive, '24h');
  assert.match(response.body, /తెలుగు సమాధానం/u);
  assert.match(response.body, /event: done/u);
});

test('a missing fixed Telugu model returns a clear error without switching models', async () => {
  let streamCalls = 0;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['omi-qwen3-interview-finetuned:latest'],
      chat: async () => 'Ready',
      streamChat: async () => {
        streamCalls += 1;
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

  assert.equal(streamCalls, 0);
  assert.match(response.body, /"code":"MODEL_MISSING"/u);
  assert.match(response.body, /ollama pull gemma3:4b/u);
  assert.doesNotMatch(response.body, /event: fallback/u);
});

test('video questions keep the fixed vision-capable model and send one key frame to Ollama', async () => {
  let promptMessages;
  let selectedModel;
  let sentOptions;
  let warmupCalls = 0;
  const interviewer = createAIInterviewer({
    ollama: {
      chatModel: 'qwen3:4b',
      embeddingModel: 'nomic-embed-text',
      listModels: async () => ['qwen3:4b', 'nomic-embed-text:latest', 'qwen2.5vl:3b', 'gemma3:4b'],
      unloadModels: async () => assert.fail('Ask Omi must not unload or switch models'),
      chat: async () => { warmupCalls += 1; return 'Ready'; },
      streamChat: async (messages, onToken, options) => {
        promptMessages = messages;
        selectedModel = options.model;
        sentOptions = options;
        onToken('A character is visible.');
      },
    },
    languageModels: { en: 'gemma3:4b', te: 'gemma3:4b', hi: 'gemma3:4b' },
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Interview me about this clip.',
    mode: 'interview',
    context: { videoFrames: ['AQID'] },
  }, response);

  assert.equal(selectedModel, 'gemma3:4b');
  assert.deepEqual(promptMessages.at(-1), {
    role: 'user',
    content: 'Interview me about this clip.',
    images: ['AQID'],
  });
  assert.equal(sentOptions.options.num_ctx, 2048);
  assert.equal(warmupCalls, 1);
  assert.match(promptMessages[0].content, /one representative frame sampled from a local video/u);
  assert.match(promptMessages[0].content, /not the full clip or its audio/u);
  assert.match(response.body, /event: done/u);
});

test('slow video requests show a thinking status without aborting or switching models', async () => {
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen2.5vl:3b'],
      chat: async () => 'Ready',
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
    languageModels: { en: 'qwen2.5vl:3b', te: 'qwen2.5vl:3b', hi: 'qwen2.5vl:3b' },
    firstTokenTimeoutMs: 10,
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'Describe this video.',
    mode: 'doubt',
    context: { videoFrames: ['AQID'] },
  }, response);

  assert.match(response.body, /I can see the video frames/u);
  assert.match(response.body, /Still thinking/u);
  assert.doesNotMatch(response.body, /event: fallback/u);
  assert.match(response.body, /event: done/u);
});

test('video questions report when no local vision model is installed', async () => {
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => ['qwen3:4b'] },
    languageModels: { en: 'qwen3:4b', te: 'qwen3:4b', hi: 'qwen3:4b' },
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
  assert.match(prompt, /original anime-style AI mentor/u);
  assert.match(prompt, /explains ideas clearly with simple examples/u);
  assert.match(prompt, /Current mode: doubt/u);
  assert.match(prompt, /What is an idempotent API/u);
  assert.match(prompt, /study-notes\.pdf, page 4/u);
  assert.match(prompt, /Idempotent operations can be repeated safely/u);
  assert.equal(sentOptions.model, 'qwen3:4b');
  assert.equal(sentOptions.keepAlive, '24h');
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
  assert.equal(historyMessages.length, 6);
  assert.ok(historyMessages.every(({ content }) => content.length <= 300));
  assert.match(historyMessages[0].content, /history-14$/u);
  assert.match(historyMessages.at(-1).content, /history-19\?$/u);
  assert.match(promptMessages[0].content, /Asked question 99/u);
  assert.doesNotMatch(promptMessages[0].content, /Asked question 93/u);
  assert.equal(embeddingCalls, 0);
  assert.equal(sentOptions.options.num_predict, CHAT_TOKEN_LIMITS.english);
  assert.equal(CHAT_TOKEN_LIMITS.english, 150);
  assert.equal(CHAT_TOKEN_LIMITS.multilingual, 180);
  assert.match(promptMessages[0].content, /first sentence fewer than 12 words/u);
  assert.equal(sentOptions.options.num_ctx, 2048);
  assert.match(response.body, /event: done/u);
});

test('uses the configured English token budget for doubt replies', async () => {
  let sentOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      streamChat: async (_messages, onToken, options) => {
        sentOptions = options;
        onToken('React is a JavaScript library.');
        return {};
      },
    },
    interviewerModel: 'qwen3:4b',
    languageModels: { en: 'qwen3:4b' },
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'What is React?', mode: 'doubt', speechEnabled: false }, response);

  assert.equal(sentOptions.options.num_predict, CHAT_TOKEN_LIMITS.english);
});

test('uses the configured native-language token budget for Telugu replies', async () => {
  let sentOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['gemma3:4b'],
      streamChat: async (_messages, onToken, options) => {
        sentOptions = options;
        onToken('తెలుగు సమాధానం.');
        return {};
      },
    },
    languageModels: { en: 'gemma3:4b', te: 'gemma3:4b', hi: 'gemma3:4b' },
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'ప్రశ్న', language: 'Telugu', mode: 'doubt', speechEnabled: false }, response);

  assert.equal(sentOptions.options.num_predict, CHAT_TOKEN_LIMITS.multilingual);
});

test('a slow first token keeps the configured model and shows a thinking status', async () => {
  const usedModels = [];
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b', 'qwen2.5:3b'],
      streamChat: async (_messages, onToken, { model, signal, allowFallback }) => {
        usedModels.push(model);
        assert.equal(allowFallback, false);
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(signal.aborted, false);
        onToken('Configured model answer.');
        return { totalDurationNs: 10_000_000 };
      },
    },
    languageModels: { en: 'qwen3:4b', te: 'qwen3:4b', hi: 'qwen3:4b' },
    firstTokenTimeoutMs: 10,
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Explain this idea.', mode: 'doubt' }, response);

  assert.deepEqual(usedModels, ['qwen3:4b']);
  assert.match(response.body, /Still thinking/u);
  assert.match(response.body, /Configured model answer/u);
  assert.doesNotMatch(response.body, /event: fallback/u);
  assert.doesNotMatch(response.body, /switched to/u);
});

test('startup warmup reports a fixed model failure instead of warming a fallback', async () => {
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
    languageModels: { en: 'qwen3:4b', te: 'qwen3:4b', hi: 'qwen3:4b' },
  });

  await assert.rejects(interviewer.warmup(), /warmup timed out/u);
  assert.deepEqual(warmed.map(({ model }) => model), ['qwen3:4b']);
  assert.ok(warmed.every(({ signal }) => signal instanceof AbortSignal));
});

test('streams sentence audio and mouth cues in reply order', async () => {
  const spoken = [];
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      streamChat: async (_messages, onToken) => {
        onToken('First sentence. ');
        onToken('Second sentence.');
      },
    },
    speech: {
      synthesizeWithLipSync: async (text, options) => {
        spoken.push({ text, language: options.language });
        return {
          audioUrl: `/api/interviewer/audio/${spoken.length}.wav`,
          mouthCues: [{ start: 0, end: 0.2, value: 'A' }],
        };
      },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Tell me something.', mode: 'doubt' }, response, 'owner');

  assert.deepEqual(spoken, [
    { text: 'First sentence.', language: 'en' },
    { text: 'Second sentence.', language: 'en' },
  ]);
  assert.match(response.body, /event: speech\ndata: \{"text":"First sentence\."/u);
  assert.ok(response.body.indexOf('First sentence.') < response.body.indexOf('Second sentence.'));
  assert.match(response.body, /"mouthCues":\[\{"start":0,"end":0\.2,"value":"A"\}\]/u);
  assert.match(response.body, /event: done/u);
});

test('starts the next sentence synthesis while preserving audio delivery order', async () => {
  const started = [];
  let resolveFirstAudio;
  const firstAudio = new Promise((resolve) => { resolveFirstAudio = resolve; });
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      streamChat: async (_messages, onToken) => {
        onToken('First sentence. ');
        await new Promise((resolve) => setImmediate(resolve));
        onToken('Second sentence.');
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(started, ['First sentence.', 'Second sentence.']);
        resolveFirstAudio({
          audioUrl: '/api/interviewer/audio/1.wav',
          mouthCues: [{ start: 0, end: 0.2, value: 'A' }]
        });
      },
    },
    speech: {
      synthesizeWithLipSync: async (text) => {
        started.push(text);
        if (text === 'First sentence.') return firstAudio;
        return {
          audioUrl: '/api/interviewer/audio/2.wav',
          mouthCues: [{ start: 0, end: 0.2, value: 'B' }]
        };
      },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Tell me something.', mode: 'doubt' }, response, 'owner');

  assert.ok(response.body.indexOf('/audio/1.wav') < response.body.indexOf('/audio/2.wav'));
});

test('keeps the text reply flowing when local speech generation fails', async () => {
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      streamChat: async (_messages, onToken) => { onToken('The text reply survives.'); },
    },
    speech: {
      synthesizeWithLipSync: async () => { throw new Error('Piper is unavailable.'); },
    },
    interviewerModel: 'qwen3:4b',
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Explain this idea.', mode: 'doubt' }, response);

  assert.match(response.body, /event: token\ndata: \{"text":"The text reply survives\."\}/u);
  assert.match(response.body, /event: speechError/u);
  assert.match(response.body, /event: done/u);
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

function fakeStreamingModel(tokens, seen = {}) {
  return async (messages, onToken, options) => {
    seen.messages = messages;
    seen.options = options;
    for (const token of tokens) {
      if (options.signal?.aborted) {
        seen.aborted = true;
        const error = new Error('The operation was aborted.');
        error.name = 'AbortError';
        throw error;
      }
      onToken(token);
      seen.generated = (seen.generated || 0) + 1;
    }
    return {};
  };
}

function streamedText(body) {
  return [...body.matchAll(/event: token\ndata: (.+)\n/gu)].map(([, data]) => JSON.parse(data).text).join('');
}

test('a spoken reply stops generating at the sentence limit and still completes', async () => {
  const seen = {};
  const tokens = ['One.', ' Two.', ' Three.', ' Four.', ' Five', ' never', ' finished.', ' Six.'];
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => ['qwen3:4b'], streamChat: fakeStreamingModel(tokens, seen) },
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Why is the sky blue?', mode: 'doubt', speechEnabled: false }, response);

  assert.equal(streamedText(response.body), 'One. Two. Three. Four.');
  assert.equal(seen.aborted, true);
  assert.ok(seen.generated < tokens.length);
  assert.match(response.body, /event: done/u);
  assert.doesNotMatch(response.body, /event: error/u);
});

test('the sentence limit does not cut a decimal number at the end of a token', async () => {
  const seen = {};
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['qwen3:4b'],
      streamChat: fakeStreamingModel(['A.', ' B.', ' C.', ' Use version 3.', '5 today.', ' Extra.'], seen),
    },
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'Which version?', mode: 'doubt', speechEnabled: false }, response);

  assert.equal(streamedText(response.body), 'A. B. C. Use version 3.5 today.');
});

test('Telugu replies stop at the sentence limit without an error', async () => {
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['gemma3:4b'],
      streamChat: fakeStreamingModel(['ఒకటి.', ' రెండు.', ' మూడు.', ' నాలుగు.', ' ఐదు.']),
    },
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'రియాక్ట్ అంటే ఏమిటి?', language: 'Telugu', mode: 'doubt', speechEnabled: false }, response);

  assert.equal(streamedText(response.body), 'ఒకటి. రెండు. మూడు. నాలుగు.');
  assert.match(response.body, /event: done/u);
});

test('lessons, code and detailed answers are not cut at the spoken sentence limit', async () => {
  const tokens = ['One.', ' Two.', ' Three.', ' Four.', ' Five.', ' Six.'];
  for (const [mode, message] of [
    ['teach', 'Teach me closures'],
    ['doubt', 'Explain closures in detail'],
    ['doubt', 'वाक्य विस्तार से समझाओ']
  ]) {
    const interviewer = createAIInterviewer({
      ollama: { listModels: async () => ['qwen3:4b'], streamChat: fakeStreamingModel(tokens) },
    });
    const response = new MockResponse();
    await interviewer.stream({ message, mode, speechEnabled: false }, response);
    assert.equal(streamedText(response.body), tokens.join(''), `${mode}: ${message}`);
  }
});

test('Telugu prompts carry one compact script rule and a smaller history budget', async () => {
  const seen = {};
  const interviewer = createAIInterviewer({
    ollama: { listModels: async () => ['gemma3:4b'], streamChat: fakeStreamingModel(['సరే.'], seen) },
  });
  const response = new MockResponse();

  await interviewer.stream({
    message: 'రియాక్ట్ అంటే ఏమిటి?',
    language: 'Telugu',
    mode: 'doubt',
    speechEnabled: false,
    history: Array.from({ length: 10 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `${'అ'.repeat(500)}-${index}`,
    })),
  }, response);

  const history = seen.messages.slice(1, -1);
  assert.equal(history.length, 4);
  assert.ok(history.every(({ content }) => content.length <= 200));
  assert.match(history.at(-1).content, /-9$/u);
  assert.match(seen.messages[0].content, /Reply language: Telugu/u);
  assert.doesNotMatch(seen.messages[0].content, /తెలుగు జవాబు శైలి ఉదాహరణలు/u);
});

test('Telugu replies start lip-synced speech at the first comma instead of waiting for the full stop', async () => {
  const started = [];
  let streamOptions;
  const interviewer = createAIInterviewer({
    ollama: {
      listModels: async () => ['gemma3:4b'],
      streamChat: async (_messages, onToken, options) => {
        streamOptions = options;
        onToken('రియాక్ట్ అనేది ఒక జావాస్క్రిప్ట్ లైబ్రరీ, ');
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(started, ['రియాక్ట్ అనేది ఒక జావాస్క్రిప్ట్ లైబ్రరీ,']);
        onToken('దీనితో యూజర్ ఇంటర్‌ఫేస్ తయారు చేస్తాం.');
      }
    },
    speech: {
      synthesizeWithLipSync: async (text) => {
        started.push(text);
        return { audioUrl: `/api/interviewer/audio/${started.length}.wav`, mouthCues: [] };
      }
    },
    languageModels: { en: 'gemma3:4b', te: 'gemma3:4b', hi: 'gemma3:4b' }
  });
  const response = new MockResponse();

  await interviewer.stream({ message: 'React ante enti?', mode: 'doubt', language: 'Telugu' }, response, 'owner');

  assert.equal(streamOptions.strictTelugu, false);
  assert.equal(streamOptions.options.num_ctx, 2048);
  assert.deepEqual(started, [
    'రియాక్ట్ అనేది ఒక జావాస్క్రిప్ట్ లైబ్రరీ,',
    'దీనితో యూజర్ ఇంటర్‌ఫేస్ తయారు చేస్తాం.'
  ]);
});
