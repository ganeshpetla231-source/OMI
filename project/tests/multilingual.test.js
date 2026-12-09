import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

async function withServer(app, run) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function request(url, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('authorization', 'Bearer multilingual-test');
  return fetch(url, { ...options, headers });
}

test('PDF Q&A translates non-English retrieval queries locally and answers in the selected language', async () => {
  const pdf = {
    id: 'pdf-1',
    ownerId: 'owner-1',
    name: 'notes.pdf',
    chunks: [{ id: 'chunk-1', ownerId: 'owner-1', text: 'PostgreSQL stores relational data.', pages: [2], embedding: [1, 0] }]
  };
  let embeddedQuestion;
  let answerMessages;
  const app = createApp({
    verifyToken: (token) => token === 'multilingual-test' ? 'owner-1' : null,
    documentStorage: { list: async () => [pdf], find: async () => pdf },
    ollama: {
      chatModel: 'local-model',
      embed: async ([text]) => {
        embeddedQuestion = text;
        return [[1, 0]];
      },
      chat: async () => 'What data does PostgreSQL store?',
      requireModel: async () => {},
      streamChat: async (messages, onToken) => {
        answerMessages = messages;
        onToken('PostgreSQL సంబంధిత డేటాను నిల్వ చేస్తుంది.');
      }
    }
  });

  await withServer(app, async (baseUrl) => {
    const response = await request(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'PostgreSQL ఏమి నిల్వ చేస్తుంది?', documentId: 'pdf-1', language: 'te' })
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(embeddedQuestion, 'What data does PostgreSQL store?');
    assert.match(answerMessages[0].content, /Telugu/u);
    assert.match(answerMessages[0].content, /native script/u);
    assert.match(body, /PostgreSQL సంబంధిత డేటాను నిల్వ చేస్తుంది/u);
  });
});

test('starting and switching interview language keeps the same session and saved question', async () => {
  const saved = [];
  const chatPrompts = [];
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
    verifyToken: (token) => token === 'multilingual-test' ? 'owner-1' : null,
    interviewStorage,
    ollama: {
      chat: async (messages) => {
        chatPrompts.push(messages[0].content);
        if (messages[0].content.startsWith('Translate every natural-language value')) {
          return JSON.stringify({
            currentQuestion: 'आप इस विषय को कैसे समझाएँगे?',
            pendingQuestion: '',
            pendingSkipQuestion: '',
            skippedQuestions: [],
            turns: []
          });
        }
        return JSON.stringify({ question: 'What is the key idea?' });
      }
    }
  });

  await withServer(app, async (baseUrl) => {
    const startResponse = await request(`${baseUrl}/api/interviews`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: 'React', difficulty: 'easy', language: 'en' })
    });
    const started = await startResponse.json();
    assert.equal(startResponse.status, 201);

    const switchResponse = await request(`${baseUrl}/api/interviews/${started.id}/language`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: 'hi' })
    });
    const switched = await switchResponse.json();
    assert.equal(switchResponse.status, 200);
    assert.equal(switched.id, started.id);
    assert.equal(switched.language, 'hi');
    assert.equal(switched.currentQuestion, 'आप इस विषय को कैसे समझाएँगे?');
    assert.equal(switched.questionIndex, 1);
    assert.equal(saved[0].ownerId, 'owner-1');
    assert.match(chatPrompts[0], /English/u);
    assert.match(chatPrompts[1], /Hindi/u);
  });
});
