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
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
    }
    return responseForChunks([
      { message: { content: 'A normal ' } },
      { message: { content: 'answer.' }, done: true }
    ]);
  };
  const client = createOllamaClient({ baseUrl: 'http://127.0.0.1:11434', fetchImpl });
  const tokens = [];

  await client.streamChat([{ role: 'user', content: 'Question?' }], (token) => tokens.push(token));

  assert.equal(tokens.join(''), 'A normal answer.');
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
