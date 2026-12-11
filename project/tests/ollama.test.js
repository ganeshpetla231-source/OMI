import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaClient } from '../server/ollama.js';

const testLanguageModels = { en: 'qwen3:4b', te: 'gemma3:4b', hi: 'gemma3:4b' };

function responseForChunks(chunks) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`${JSON.stringify(chunk)}\n`));
      controller.close();
    }
  });
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
}

test('streamed Qwen reasoning is withheld and only the answer is emitted', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    return responseForChunks([
      { message: { content: '<thi' } },
      { message: { content: 'nk>Private reasoning stays hidden ' } },
      { message: { content: '</thi' } },
      { message: { content: 'nk>\nShort answer' } },
      { message: { content: '.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Question?' }], (token) => tokens.push(token));

  assert.equal(tokens.join(''), '\nShort answer.');
});

test('streamChat can fail on the selected model without trying its fallback', async () => {
  const requestedModels = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    if (url.endsWith('/api/chat')) {
      requestedModels.push(JSON.parse(options.body).model);
      throw new Error('simulated fixed-model failure');
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  await assert.rejects(
    client.streamChat([{ role: 'user', content: 'What is React?' }], () => {}, {
      model: 'gemma3:4b',
      fallbackModel: 'qwen3:4b',
      allowFallback: false
    }),
    { code: 'OLLAMA_OFFLINE' }
  );
  assert.deepEqual(requestedModels, ['gemma3:4b']);
});

test('an empty leading thinking block is skipped and the answer still streams', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    return responseForChunks([
      { message: { content: '\n</th' } },
      { message: { content: 'ink>\n\nHello' } },
      { message: { content: ' there.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Hi' }], (token) => tokens.push(token));

  assert.equal(tokens.join('').trim(), 'Hello there.');
});

test('a plain answer streams token by token instead of waiting for the whole reply', async () => {
  let releaseLastChunk;
  const lastChunkGate = new Promise((resolve) => { releaseLastChunk = resolve; });
  const encoder = new TextEncoder();
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    const body = new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ message: { content: 'First words' } })}\n`));
        await lastChunkGate;
        controller.enqueue(encoder.encode(`${JSON.stringify({ message: { content: ' arrive early.' }, done: true })}\n`));
        controller.close();
      }
    });
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];
  let resolveFirstToken;
  const firstToken = new Promise((resolve) => { resolveFirstToken = resolve; });

  const streaming = client.streamChat([{ role: 'user', content: 'Question?' }], (token) => {
    tokens.push(token);
    resolveFirstToken();
  });
  await firstToken;
  assert.equal(tokens.join(''), 'First words');

  releaseLastChunk();
  await streaming;
  assert.equal(tokens.join(''), 'First words arrive early.');
});

test('ordinary streamed content without thinking markers is preserved', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    requestBody = JSON.parse(options.body);
    return responseForChunks([
      { message: { content: 'A normal ' } },
      { message: { content: 'answer.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Question?' }], (token) => tokens.push(token));

  assert.equal(tokens.join(''), 'A normal answer.');
  assert.deepEqual(requestBody.options, { num_predict: 512 });
  assert.equal(requestBody.keep_alive, '30m');
  assert.equal(requestBody.think, false);
});

test('unloads only requested running models and keeps unrelated Ollama models loaded', async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith('/api/ps')) {
      return new Response(JSON.stringify({
        models: [
          { name: 'qwen3:4b' },
          { name: 'qwen2.5vl:3b' },
          { name: 'user-local-model:latest' }
        ]
      }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  await client.unloadModels(['qwen3:4b']);

  assert.equal(requests.filter(({ url }) => url.endsWith('/api/generate')).length, 1);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    model: 'qwen3:4b',
    prompt: '',
    stream: false,
    keep_alive: 0
  });
});

test('keeps configured chat models and embeddings loaded for subsequent requests', async () => {
  const running = new Set(['qwen3:4b', 'nomic-embed-text']);
  const unloaded = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) {
      return new Response(JSON.stringify({ models: [...running].map((name) => ({ name })) }));
    }
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [
        { name: 'qwen3:4b' },
        { name: 'gemma3:4b' },
        { name: 'nomic-embed-text' }
      ] }));
    }
    if (url.endsWith('/api/generate')) {
      const body = JSON.parse(options.body);
      unloaded.push(body.model);
      running.delete(body.model);
      return new Response(JSON.stringify({ done: true }));
    }
    if (url.endsWith('/api/chat')) {
      running.add(JSON.parse(options.body).model);
      return new Response(JSON.stringify({ message: { content: 'తెలుగు సమాధానం.' } }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  await client.chat([{ role: 'user', content: 'Reply.' }], { language: 'te' });

  assert.deepEqual(unloaded, []);
  assert.deepEqual([...running].sort(), ['gemma3:4b', 'nomic-embed-text', 'qwen3:4b']);
});

test('structured streaming emits only the decoded answer field', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    requestBody = JSON.parse(options.body);
    return responseForChunks([
      { message: { content: '{"ans' } },
      { message: { content: 'wer":"A clean \\"final\\" answer.\\nUse this.' } },
      { message: { content: '"}' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];
  const format = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
    additionalProperties: false
  };

  await client.streamChat([{ role: 'user', content: 'Question?' }], (token) => tokens.push(token), {
    format,
    jsonField: 'answer'
  });

  assert.equal(tokens.join(''), 'A clean "final" answer.\nUse this.');
  assert.deepEqual(requestBody.format, format);
  assert.equal(requestBody.think, false);
});

function jsonAnswerClient(chunks) {
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    return responseForChunks(chunks);
  };
  return createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
}

const answerFormat = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false
};

test('a JSON answer cut off at the token limit keeps the streamed text instead of failing', async () => {
  const client = jsonAnswerClient([
    { message: { content: '{"answer":"Closures keep access to' } },
    { message: { content: ' their outer scope' }, done: true, done_reason: 'length' }
  ]);
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Question?' }], (token) => tokens.push(token), {
    format: answerFormat,
    jsonField: 'answer'
  });

  assert.equal(tokens.join(''), 'Closures keep access to their outer scope');
});

test('a JSON answer that ends early without reaching the token limit is still reported', async () => {
  const client = jsonAnswerClient([
    { message: { content: '{"answer":"Half an answer' }, done: true, done_reason: 'stop' }
  ]);

  await assert.rejects(
    client.streamChat([{ role: 'user', content: 'Question?' }], () => {}, {
      format: answerFormat,
      jsonField: 'answer',
      fallbackModel: 'qwen3:4b',
      model: 'qwen3:4b'
    }),
    /incomplete answer/u
  );
});

test('non-streamed chat returns only content after the Qwen reasoning marker', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    return new Response(JSON.stringify({
      message: { content: 'Private reasoning</think>\n{"question":"A valid question?"}' }
    }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  const result = await client.chat([{ role: 'user', content: 'Generate one question.' }]);

  assert.equal(result, '{"question":"A valid question?"}');
});

test('question embeddings are cached locally and returned as independent vectors', async () => {
  let tagRequests = 0;
  let embeddingRequests = 0;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      tagRequests += 1;
      return new Response(JSON.stringify({ models: [{ name: 'nomic-embed-text' }] }));
    }
    embeddingRequests += 1;
    const { input } = JSON.parse(options.body);
    return new Response(JSON.stringify({
      embeddings: input.map((text) => [text.length, 1])
    }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const [first] = await client.embed(['A repeated interview question?']);
  first[0] = 0;
  const [cached] = await client.embed(['A repeated interview question?']);

  assert.equal(tagRequests, 1);
  assert.equal(embeddingRequests, 1);
  assert.equal(cached[0], 'A repeated interview question?'.length);
});

test('routes Telugu and Hindi chat to the configured native-language model', async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    if (url.endsWith('/api/chat')) {
      requests.push(JSON.parse(options.body));
      const content = requests.length === 1 ? 'తెలుగు సమాధానం.' : 'हिन्दी उत्तर।';
      return new Response(JSON.stringify({ message: { content } }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  assert.equal(await client.chat([{ role: 'user', content: 'Ask a question' }], { language: 'te' }), 'తెలుగు సమాధానం.');
  assert.equal(await client.chat([{ role: 'user', content: 'Ask a question' }], { language: 'hi' }), 'हिन्दी उत्तर।');
  assert.deepEqual(requests.map(({ model }) => model), ['gemma3:4b', 'gemma3:4b']);
  assert.match(requests[0].messages[0].content, /Telugu script/u);
  assert.match(requests[1].messages[0].content, /Devanagari script/u);
});

test('retries invalid Telugu output once before returning a native-script answer', async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    if (url.endsWith('/api/chat')) {
      const body = JSON.parse(options.body);
      requests.push(body);
      const responseCount = requests.filter((requestBody) => requestBody.model === 'gemma3:4b').length;
      const content = responseCount === 1 ? '???' : 'తెలుగు సమాధానం.';
      return new Response(JSON.stringify({ message: { content } }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  assert.equal(
    await client.chat([{ role: 'user', content: 'Explain a project.' }], { language: 'te' }),
    'తెలుగు సమాధానం.'
  );
  assert.equal(requests.filter(({ model }) => model === 'gemma3:4b').length, 2);
});

test('invalid fallback output does not silently change a Telugu reply to English', async () => {
  const requests = [];
  const notices = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    if (url.endsWith('/api/chat')) {
      requests.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ message: { content: 'English fallback answer.' } }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  await assert.rejects(
    client.chat([{ role: 'user', content: 'Explain a project.' }], {
      language: 'te',
      onFallback: (notice) => notices.push(notice)
    }),
    { code: 'INVALID_LANGUAGE_RESPONSE' }
  );
  assert.deepEqual(requests.map(({ model }) => model), ['qwen3:4b', 'qwen3:4b']);
  assert.match(requests[0].messages[0].content, /Reply only in Telugu using Telugu script/u);
  assert.match(notices[0], /మరో స్థానిక మోడల్/u);
});

test('invalid Telugu output falls back to a model that still answers in Telugu', async () => {
  const requests = [];
  const notices = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    if (url.endsWith('/api/chat')) {
      const body = JSON.parse(options.body);
      requests.push(body);
      const content = body.model === 'gemma3:4b' ? '???' : 'తెలుగు fallback సమాధానం.';
      return new Response(JSON.stringify({ message: { content } }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  const result = await client.chat([{ role: 'user', content: 'Explain a project.' }], {
    language: 'te',
    onFallback: (notice) => notices.push(notice)
  });

  assert.equal(result, 'తెలుగు fallback సమాధానం.');
  assert.deepEqual(requests.map(({ model }) => model), ['gemma3:4b', 'gemma3:4b', 'qwen3:4b']);
  assert.match(requests[2].messages[0].content, /Reply only in Telugu using Telugu script/u);
  assert.equal(notices.length, 1);
});

test('English-heavy Telugu output is rejected even when it contains a Telugu word', async () => {
  const contents = [
    'This answer is in English.',
    'This English answer only has తెలుగు.',
    'జావాస్క్రిప్ట్ ప్రామిస్ అనేది అసింక్రోనస్ పనిని నిర్వహించే ఒక మార్గం.'
  ];
  const requests = [];
  let generation = 0;
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    const body = JSON.parse(options.body);
    requests.push(body);
    const content = contents[generation];
    generation += 1;
    return new Response(JSON.stringify({ message: { content } }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  const result = await client.chat([{ role: 'user', content: 'Explain a project.' }], { language: 'te' });

  assert.equal(result, contents[2]);
  assert.deepEqual(requests.map(({ model }) => model), ['gemma3:4b', 'gemma3:4b', 'qwen3:4b']);
});

test('streamed Telugu output is buffered until native script validation succeeds', async () => {
  let generation = 0;
  let firstAttemptSignal;
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    generation += 1;
    if (generation === 1) firstAttemptSignal = options.signal;
    return responseForChunks([
      { message: { content: generation === 1 ? 'English only.' : 'తెలుగు సమాధానం.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Reply.' }], (token) => tokens.push(token), { language: 'te' });

  assert.equal(generation, 2);
  assert.equal(firstAttemptSignal?.aborted, true);
  assert.equal(tokens.join(''), 'తెలుగు సమాధానం.');
});

test('streams a valid native-script first sentence before the model finishes', async () => {
  const encoder = new TextEncoder();
  let controller;
  let resolveFirstSentence;
  const firstSentence = new Promise((resolve) => { resolveFirstSentence = resolve; });
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }] }));
    }
    return new Response(new ReadableStream({
      start(streamController) {
        controller = streamController;
        streamController.enqueue(encoder.encode('{"message":{"content":"తెలుగు సమాధానం."},"done":false}\n'));
      }
    }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];
  const request = client.streamChat([{ role: 'user', content: 'Reply.' }], (token) => {
    tokens.push(token);
    resolveFirstSentence();
  }, { language: 'te' });

  await firstSentence;
  assert.equal(tokens.join(''), 'తెలుగు సమాధానం.');
  controller.enqueue(encoder.encode('{"message":{"content":" తరువాతి వాక్యం."},"done":true}\n'));
  controller.close();
  await request;
  assert.equal(tokens.join(''), 'తెలుగు సమాధానం. తరువాతి వాక్యం.');
});

test('invalid streamed native-language output is retried once before any text is emitted', async () => {
  let generation = 0;
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    const body = JSON.parse(options.body);
    requests.push(body);
    generation += 1;
    return responseForChunks([
      { message: { content: generation === 1 ? 'English only.' : 'తెలుగు సమాధానం.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Reply.' }], (token) => tokens.push(token), { language: 'te' });

  assert.deepEqual(requests.map(({ model }) => model), ['gemma3:4b', 'gemma3:4b']);
  assert.match(requests[1].messages.at(-1).content, /మొదటి వాక్యాన్ని తెలుగు లిపిలో మాత్రమే/u);
  assert.equal(tokens.join(''), 'తెలుగు సమాధానం.');
});

test('a mostly Telugu first sentence with an English technical term streams without a retry', async () => {
  let generation = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }] }));
    generation += 1;
    return responseForChunks([
      { message: { content: 'రియాక్ట్ లో useState అనేది స్థితిని నిర్వహించే హుక్.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'useState?' }], (token) => tokens.push(token), { language: 'te', strictTelugu: true });

  assert.equal(generation, 1);
  assert.equal(tokens.join(''), 'రియాక్ట్ లో useState అనేది స్థితిని నిర్వహించే హుక్.');
});

test('strict Telugu still retries an English-heavy first sentence', async () => {
  let generation = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }] }));
    generation += 1;
    return responseForChunks([
      { message: { content: generation === 1 ? 'React is a library, అవును.' : 'రియాక్ట్ ఒక లైబ్రరీ.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'React?' }], (token) => tokens.push(token), { language: 'te', strictTelugu: true });

  assert.equal(generation, 2);
  assert.equal(tokens.join(''), 'రియాక్ట్ ఒక లైబ్రరీ.');
});
