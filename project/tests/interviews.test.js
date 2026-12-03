import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, evaluateInterviewAnswer, generateQuestion, parseEvaluation } from '../server/interviews.js';

const goodEvaluation = {
  score: 8,
  good: ['Clear reasoning'],
  missing: ['Add a measurable result'],
  better_answer: 'I would explain the steps and quantify the result.',
  next_question: 'How would you measure success?',
  covered_topics: ['Project outcomes'],
  coverage_complete: false
};

test('interview feedback accepts the required JSON shape and range', () => {
  assert.deepEqual(parseEvaluation(JSON.stringify(goodEvaluation)), goodEvaluation);
  assert.throws(() => parseEvaluation(JSON.stringify({ ...goodEvaluation, score: 11 })));
  assert.throws(() => parseEvaluation(JSON.stringify({ ...goodEvaluation, next_question: '' })));
  assert.throws(() => parseEvaluation(JSON.stringify({
    score: 0,
    good: [],
    missing: [],
    better_answer: '',
    next_question: '',
    covered_topics: [],
    coverage_complete: false
  }), { isFinal: true }));
  assert.throws(() => parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    score: 0,
    missing: []
  }), { isFinal: true }));
  assert.throws(() => parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    score: 0
  }), { isFinal: true }));
  assert.equal(parseEvaluation(JSON.stringify({ ...goodEvaluation, next_question: '' }), { isFinal: true }).next_question, '');
});

test('invalid model JSON is retried once and valid feedback is returned', async () => {
  let calls = 0;
  const result = await evaluateInterviewAnswer({
    chat: async () => {
      calls += 1;
      return calls === 1 ? 'not json' : JSON.stringify(goodEvaluation);
    }
  }, {
    topic: 'communication',
    difficulty: 'easy',
    question: 'Tell me about a project.',
    answer: 'I built a small application.'
  });
  assert.equal(calls, 2);
  assert.equal(result.score, 8);
});

test('invalid model JSON after one retry surfaces an explicit error', async () => {
  let calls = 0;
  await assert.rejects(
    evaluateInterviewAnswer({ chat: async () => { calls += 1; return 'not json'; } }, {
      topic: 'communication',
      difficulty: 'easy',
      question: 'Tell me about a project.',
      answer: 'I built a small application.'
    }),
    (error) => error.code === 'INVALID_EVALUATION' && error.status === 502
  );
  assert.equal(calls, 2);
});

test('answer evaluation uses compact coverage context and rejects repeated questions', async () => {
  let calls = 0;
  let prompt = '';
  const result = await evaluateInterviewAnswer({
    chat: async (messages) => {
      calls += 1;
      prompt = messages[1].content;
      return JSON.stringify({
        ...goodEvaluation,
        next_question: calls === 1 ? 'Tell me about a project.' : 'How would you measure success?'
      });
    }
  }, {
    topic: 'communication',
    difficulty: 'easy',
    question: 'Tell me about a project.',
    answer: 'I built a small application.',
    askedQuestions: ['Tell me about a project.'],
    coveredTopics: ['Project planning'],
    weakAreas: ['Add a measurable result'],
    round: 2,
    coverageComplete: true
  });
  assert.equal(calls, 2);
  assert.equal(result.next_question, 'How would you measure success?');
  assert.match(prompt, /Interview round: 2/u);
  assert.match(prompt, /Covered topics so far:\n- Project planning/u);
  assert.match(prompt, /Weak areas to revisit:\n- Add a measurable result/u);
});

test('answer evaluation checks older questions but allows a deeper follow-up to the current question', async () => {
  const previous = 'How do you store component state in React?';
  const current = 'How do you share state across React components?';
  const repeated = 'How do you store component state in React without duplicating updates?';
  const followUp = 'How do you test state updates across several components?';
  let chatCalls = 0;
  const embeddingInputs = [];
  const result = await evaluateInterviewAnswer({
    chat: async () => {
      chatCalls += 1;
      return JSON.stringify({
        ...goodEvaluation,
        next_question: chatCalls === 1 ? repeated : followUp
      });
    },
    embed: async (texts) => {
      embeddingInputs.push(texts);
      return texts.map((text) => (
        text === repeated || text === previous
          ? [1, 0, 0]
          : text === current
            ? [0, 1, 0]
            : [0, 0.8, 0.6]
      ));
    }
  }, {
    topic: 'React state',
    difficulty: 'easy',
    question: current,
    answer: 'Lift shared state to a common parent.',
    askedQuestions: [previous, current]
  });
  assert.equal(chatCalls, 2);
  assert.equal(result.next_question, followUp);
  assert.deepEqual(embeddingInputs, [[repeated, previous, current], [followUp, previous, current]]);
});

test('answer evaluation keeps feedback and selects a checked fallback after repeated ungrounded questions', async () => {
  const current = 'How do you manage shared state in React?';
  const result = await evaluateInterviewAnswer({
    chat: async () => JSON.stringify({ ...goodEvaluation, next_question: current }),
    embed: async (texts) => texts.map((text) => (
      text === current ? [1, 0] : [0, 1]
    ))
  }, {
    topic: 'React state management',
    difficulty: 'easy',
    question: current,
    answer: 'I lift state to a common parent when components share it.',
    askedQuestions: [current]
  });
  assert.equal(result.score, goodEvaluation.score);
  assert.equal(result.next_question, 'What trade-offs would you consider when applying React state management in practice?');
});

test('report averages scores and highlights weak areas', () => {
  const report = buildReport({
    id: 'interview-1',
    topic: 'backend',
    turns: [
      { feedback: { score: 6, missing: ['Mention trade-offs'] } },
      { feedback: { score: 9, missing: ['Discuss testing'] } }
    ]
  });
  assert.equal(report.averageScore, 7.5);
  assert.deepEqual(report.weakTopics, ['Mention trade-offs']);
  assert.deepEqual(report.whatToStudyNext, ['Mention trade-offs', 'Discuss testing']);
});

test('question generation validates structured output and retries once', async () => {
  let calls = 0;
  const question = await generateQuestion({
    chat: async () => {
      calls += 1;
      return calls === 1 ? 'No JSON here' : JSON.stringify({ question: 'How do you debug a UI?' });
    }
  }, { topic: 'React', difficulty: 'easy' });
  assert.equal(calls, 2);
  assert.equal(question, 'How do you debug a UI?');
});

test('question generation retries with a distinct aspect when the model repeats a question', async () => {
  let calls = 0;
  const prompt = [];
  const question = await generateQuestion({
    chat: async (messages, options) => {
      calls += 1;
      prompt.push({ content: messages.at(-1).content, temperature: options.options.temperature });
      return JSON.stringify({
        question: calls === 1 ? 'What is the first concept?' : 'How would you apply the concept?'
      });
    }
  }, {
    topic: 'React',
    difficulty: 'easy',
    askedQuestions: ['What is the first concept?'],
    coveredTopics: ['State']
  });
  assert.equal(calls, 2);
  assert.equal(question, 'How would you apply the concept?');
  assert.equal(prompt[0].temperature, 0.6);
  assert.match(prompt[1].content, /forbidden/u);
  assert.equal(prompt[1].temperature, 0.7);
});

test('question generation rejects locally embedded semantic duplicates', async () => {
  let calls = 0;
  const previous = 'How do you verify that voice commands work without errors?';
  const question = await generateQuestion({
    chat: async () => {
      calls += 1;
      return JSON.stringify({
        question: calls === 1
          ? 'What metrics confirm that voice commands work without interruptions?'
          : 'Which accessibility options should a voice interface provide?'
      });
    },
    embed: async (texts) => texts.map((text) => (
      text.includes('metrics') || text === previous ? [1, 0] : [0, 1]
    ))
  }, {
    topic: 'voice interfaces',
    difficulty: 'easy',
    askedQuestions: [previous]
  });
  assert.equal(calls, 2);
  assert.equal(question, 'Which accessibility options should a voice interface provide?');
});

test('question generation uses a checked topic fallback when an ungrounded model repeats twice', async () => {
  const previous = 'How do you verify that voice commands work without errors?';
  const question = await generateQuestion({
    chat: async () => JSON.stringify({
      question: 'How do you verify that voice commands work without errors?'
    }),
    embed: async (texts) => texts.map((text) => (
      text === previous || text.includes('verify that voice commands')
        ? [1, 0]
        : [0, 1]
    ))
  }, {
    topic: 'voice interfaces',
    difficulty: 'easy',
    askedQuestions: [previous]
  });
  assert.equal(question, 'What trade-offs would you consider when applying voice interfaces in practice?');
});

test('question generation rejects invalid output after one retry', async () => {
  let calls = 0;
  await assert.rejects(
    generateQuestion({ chat: async () => { calls += 1; return 'not a question'; } }, { topic: 'React', difficulty: 'easy' }),
    (error) => error.code === 'INVALID_QUESTION' && error.status === 502
  );
  assert.equal(calls, 2);
});
