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
      { message: { content: 'Private reasoning stays hidden ' } },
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

test('switches chat models without loading two chat models or unloading embeddings', async () => {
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

  assert.deepEqual(unloaded, ['qwen3:4b']);
  assert.deepEqual([...running].sort(), ['gemma3:4b', 'nomic-embed-text']);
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

test('missing Telugu model falls back to English and notifies the caller', async () => {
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

  const result = await client.chat([{ role: 'user', content: 'Explain a project.' }], {
    language: 'te',
    onFallback: (notice) => notices.push(notice)
  });

  assert.equal(result, 'English fallback answer.');
  assert.deepEqual(requests.map(({ model }) => model), ['qwen3:4b']);
  assert.match(notices[0], /English మోడల్/u);
});

test('invalid Telugu output after one retry falls back to English', async () => {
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
      const content = body.model === 'gemma3:4b' ? '???' : 'English fallback answer.';
      return new Response(JSON.stringify({ message: { content } }));
    }
    return new Response(JSON.stringify({ done: true }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });

  const result = await client.chat([{ role: 'user', content: 'Explain a project.' }], {
    language: 'te',
    onFallback: (notice) => notices.push(notice)
  });

  assert.equal(result, 'English fallback answer.');
  assert.deepEqual(requests.map(({ model }) => model), ['gemma3:4b', 'gemma3:4b', 'qwen3:4b']);
  assert.equal(notices.length, 1);
});

test('streamed Telugu output is buffered until native script validation succeeds', async () => {
  let generation = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:4b' }] }));
    }
    generation += 1;
    return responseForChunks([
      { message: { content: generation === 1 ? 'English only.' : 'తెలుగు సమాధానం.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl, languageModels: testLanguageModels });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Reply.' }], (token) => tokens.push(token), { language: 'te' });

  assert.equal(generation, 2);
  assert.equal(tokens.join(''), 'తెలుగు సమాధానం.');
});
