import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaClient } from '../server/ollama.js';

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
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Question?' }], (token) => tokens.push(token));

  assert.equal(tokens.join(''), '\nShort answer.');
});

test('ordinary streamed content without thinking markers is preserved', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    requestBody = JSON.parse(options.body);
    return responseForChunks([
      { message: { content: 'A normal ' } },
      { message: { content: 'answer.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });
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
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });

  await client.unloadModels(['qwen3:4b']);

  assert.equal(requests.filter(({ url }) => url.endsWith('/api/generate')).length, 1);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    model: 'qwen3:4b',
    prompt: '',
    stream: false,
    keep_alive: 0
  });
});

test('structured streaming emits only the decoded answer field', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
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
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });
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
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    return new Response(JSON.stringify({
      message: { content: 'Private reasoning</think>\n{"question":"A valid question?"}' }
    }));
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });

  const result = await client.chat([{ role: 'user', content: 'Generate one question.' }]);

  assert.equal(result, '{"question":"A valid question?"}');
});

test('question embeddings are cached locally and returned as independent vectors', async () => {
  let tagRequests = 0;
  let embeddingRequests = 0;
  const fetchImpl = async (url, options) => {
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
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });
  const [first] = await client.embed(['A repeated interview question?']);
  first[0] = 0;
  const [cached] = await client.embed(['A repeated interview question?']);

  assert.equal(tagRequests, 1);
  assert.equal(embeddingRequests, 1);
  assert.equal(cached[0], 'A repeated interview question?'.length);
});
