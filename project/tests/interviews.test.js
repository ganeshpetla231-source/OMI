import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../server/errors.js';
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
  const zeroScore = parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    score: 0
  }), { isFinal: true });
  assert.deepEqual(zeroScore.good, []);
  assert.equal(parseEvaluation(JSON.stringify({ ...goodEvaluation, next_question: '' }), { isFinal: true }).next_question, '');
});

test('interview feedback bounds model-generated coverage metadata', () => {
  const parsed = parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    covered_topics: [' React state ', '', 9, 'a'.repeat(200), 'topic 5', 'topic 6', 'topic 7']
  }));
  assert.deepEqual(parsed.covered_topics, ['React state', 'a'.repeat(160), 'topic 5', 'topic 6', 'topic 7']);
});

test('zero-score feedback discards model-generated strengths', () => {
  const parsed = parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    score: 0,
    good: ['A positive strength that contradicts a zero score.'],
    missing: ['The answer did not address the question.']
  }));
  assert.deepEqual(parsed.good, []);
});

test('interview feedback rejects copied feedback questions and normalizes malformed follow-ups', () => {
  assert.throws(() => parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    good: ['How does React state work?']
  })));
  const parsed = parseEvaluation(JSON.stringify({
    ...goodEvaluation,
    next_question: 'How does state work? Also, how does it update? 🧵user'
  }));
  assert.equal(parsed.next_question, 'How does state work?');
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

test('interview feedback retries Ollama token-repeat failures with stronger repetition control', async () => {
  const optionsSeen = [];
  let calls = 0;
  const result = await evaluateInterviewAnswer({
    chat: async (_messages, options) => {
      optionsSeen.push(options.options);
      calls += 1;
      if (calls === 1) {
        throw new AppError(502, 'OLLAMA_ERROR', 'Ollama request failed (500): {"error":"prediction aborted, token repeat limit reached"}');
      }
      return JSON.stringify(goodEvaluation);
    }
  }, {
    topic: 'React',
    difficulty: 'easy',
    question: 'How does context update consumers?',
    answer: 'Consumers rerender when the context value changes.'
  });

  assert.equal(result.score, goodEvaluation.score);
  assert.equal(calls, 2);
  assert.equal(optionsSeen[0].repeat_penalty, 1.15);
  assert.equal(optionsSeen[1].repeat_penalty, 1.2);
});

test('placeholder evaluation is retried with concrete guidance for irrelevant answers', async () => {
  let calls = 0;
  let retryPrompt = '';
  const invalid = {
    score: 0,
    good: [],
    missing: [],
    better_answer: '',
    next_question: '',
    covered_topics: [],
    coverage_complete: false
  };
  const valid = {
    score: 0,
    good: [],
    missing: ['The answer does not address connection pool exhaustion.'],
    better_answer: 'Monitor pool usage, apply timeouts and backpressure, then tune pool capacity.',
    next_question: 'Which pool metrics would you monitor?',
    covered_topics: [],
    coverage_complete: false
  };
  const result = await evaluateInterviewAnswer({
    chat: async (messages) => {
      calls += 1;
      retryPrompt = messages.at(-1).content;
      return JSON.stringify(calls === 1 ? invalid : valid);
    }
  }, {
    topic: 'backend engineering',
    difficulty: 'medium',
    question: 'How do you detect connection pool exhaustion?',
    answer: 'I would plan carefully.'
  });

  assert.equal(calls, 2);
  assert.match(retryPrompt, /Do not return an empty\/default placeholder object/u);
  assert.match(retryPrompt, /If the answer is empty or wholly irrelevant, use score 0/u);
  assert.equal(result.score, 0);
  assert.match(result.missing[0], /connection pool exhaustion/u);
});

test('invalid model JSON after retries surfaces an explicit error', async () => {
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
  assert.equal(calls, 3);
});

test('final evaluation retry resets malformed conversation context', async () => {
  const placeholder = {
    score: 0,
    good: [],
    missing: [],
    better_answer: '',
    next_question: '',
    covered_topics: [],
    coverage_complete: false
  };
  let calls = 0;
  const result = await evaluateInterviewAnswer({
    chat: async (messages) => {
      calls += 1;
      if (calls < 3) return JSON.stringify(placeholder);
      assert.equal(messages.length, 2);
      assert.match(messages[1].content, /Final retry/u);
      return JSON.stringify(goodEvaluation);
    }
  }, {
    topic: 'communication',
    difficulty: 'easy',
    question: 'Tell me about a project.',
    answer: 'I built a small application.'
  });

  assert.equal(calls, 3);
  assert.equal(result.score, goodEvaluation.score);
});

test('answer evaluation keeps history out of scoring and rejects repeated questions', async () => {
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
  assert.match(prompt, /CANDIDATE ANSWER \(judge this text only\)/u);
  assert.doesNotMatch(prompt, /Project planning|Add a measurable result|Asked questions/u);
});

test('answer evaluation sends only reference sections relevant to the current question', async () => {
  let prompt = '';
  await evaluateInterviewAnswer({
    chat: async (messages) => {
      prompt = messages[1].content;
      return JSON.stringify(goodEvaluation);
    }
  }, {
    topic: 'React',
    difficulty: 'easy',
    question: 'Why does React state update from the latest pending state?',
    answer: 'The updater function receives the latest pending state.',
    sourceText: [
      '[PDF pages 1, 2]\nReact state updater functions receive the latest pending state.',
      '[PDF pages 8, 9]\nNode worker threads help isolate CPU-intensive server tasks.'
    ].join('\n\n')
  });

  assert.match(prompt, /latest pending state/u);
  assert.doesNotMatch(prompt, /worker threads/u);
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

test('answer evaluation generates a distinct reference-grounded question after repeated model output', async () => {
  const alreadyAsked = 'What is a React component?';
  const repeatedQuestion = 'How do React components work?';
  let calls = 0;
  const result = await evaluateInterviewAnswer({
    chat: async (messages) => {
      calls += 1;
      if (calls <= 3) {
        return JSON.stringify({ ...goodEvaluation, next_question: repeatedQuestion });
      }
      assert.match(messages[1].content, /Reference excerpts/u);
      return JSON.stringify({ question: 'How does the reference describe component state updates?' });
    }
  }, {
    topic: 'React',
    difficulty: 'easy',
    question: alreadyAsked,
    answer: 'Components render the interface.',
    sourceText: 'Components receive data through props and manage changing values with state.',
    askedQuestions: [alreadyAsked, repeatedQuestion]
  });

  assert.equal(calls, 4);
  assert.equal(result.next_question, 'How does the reference describe component state updates?');
  assert.equal(result.score, goodEvaluation.score);
});

test('report averages scores and highlights weak areas', () => {
  const report = buildReport({
    id: 'interview-1',
    topic: 'backend',
    turns: [
      { responseTimeMs: 200, feedback: { score: 6, missing: ['Mention trade-offs'] } },
      { responseTimeMs: 600, feedback: { score: 9, missing: ['Discuss testing'] } }
    ]
  });
  assert.equal(report.averageScore, 7.5);
  assert.equal(report.averageResponseTimeMs, 400);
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

test('question generation retries when the model returns multiple questions', async () => {
  let calls = 0;
  const prompt = [];
  const question = await generateQuestion({
    chat: async (messages) => {
      calls += 1;
      prompt.push(messages.at(-1).content);
      return JSON.stringify({
        question: calls === 1
          ? 'How should requests handle errors? Explain the retry behavior.'
          : 'How do you prevent duplicate requests?'
      });
    }
  }, { topic: 'API reliability', difficulty: 'medium' });

  assert.equal(calls, 2);
  assert.match(prompt[1], /one question string/u);
  assert.equal(question, 'How do you prevent duplicate requests?');
});

test('active-listening follow-ups use the previous answer and supplied story', async () => {
  let prompt = '';
  const question = await generateQuestion({
    chat: async (messages) => {
      prompt = messages[1].content;
      return JSON.stringify({ question: "Which detail changed the team's plan?" });
    }
  }, {
    topic: 'Active listening',
    difficulty: 'beginner',
    language: 'en',
    activityType: 'active-listening',
    sourceText: 'A team changed its plan after a customer reported a delay.',
    previousAnswer: 'The customer had reported that the delivery was late.',
    askedQuestions: ['What did the customer report?'],
  });

  assert.equal(question, "Which detail changed the team's plan?");
  assert.match(prompt, /The customer had reported that the delivery was late/u);
  assert.match(prompt, /A team changed its plan/u);
});

test('question generation checks semantic duplicates across the full supplied session history', async () => {
  let calls = 0;
  const firstQuestion = 'How do you make a remote team feel included?';
  const askedQuestions = [
    firstQuestion,
    ...Array.from({ length: 12 }, (_, index) => `How do you communicate update ${index + 1}?`)
  ];
  const question = await generateQuestion({
    chat: async () => {
      calls += 1;
      return JSON.stringify({
        question: calls === 1
          ? 'What helps remote colleagues feel included in the team?'
          : 'How do you explain a decision to a new teammate?'
      });
    },
    embed: async (texts) => texts.map((text) => {
      if (text === firstQuestion || text.includes('remote colleagues feel included')) return [1, 0];
      if (text.includes('How do you explain a decision')) return [0, 1];
      return [0, 0];
    })
  }, {
    topic: 'Communication',
    difficulty: 'beginner',
    askedQuestions,
  });

  assert.equal(calls, 2);
  assert.equal(question, 'How do you explain a decision to a new teammate?');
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

test('translated topic fallback is checked against earlier questions before it is returned', async () => {
  const previous = 'How do you verify that voice commands work without errors?';
  let generationCalls = 0;
  const question = await generateQuestion({
    chat: async (messages) => {
      if (messages[0].role === 'system' && messages[0].content.startsWith('Translate')) {
        return messages[1].content.includes('trade-offs')
          ? 'ముందు అడిగిన ప్రశ్న'
          : 'కొత్త ప్రశ్న';
      }
      generationCalls += 1;
      return JSON.stringify({ question: previous });
    },
    embed: async (texts) => texts.map((text) => (
      text === previous || text.includes('trade-offs') || text === 'ముందు అడిగిన ప్రశ్న?'
        ? [1, 0]
        : [0, 1]
    ))
  }, {
    topic: 'voice interfaces',
    difficulty: 'easy',
    language: 'te',
    askedQuestions: [previous]
  });

  assert.equal(generationCalls, 2);
  assert.equal(question, 'కొత్త ప్రశ్న?');
});

test('question generation uses a distinct question grounded in PDF text when the model repeats twice', async () => {
  const previous = 'How do React components receive data?';
  const question = await generateQuestion({
    chat: async () => JSON.stringify({ question: previous })
  }, {
    topic: 'React',
    difficulty: 'easy',
    sourceText: 'Components receive values through props. State updates trigger a render. Lift shared state to a common parent when multiple components need it.',
    askedQuestions: [previous]
  });

  assert.equal(
    question,
    'According to the PDF, what does this point mean: "Components receive values through props"?'
  );
  assert.notEqual(question, previous);
});

test('question generation rejects invalid output after one retry', async () => {
  let calls = 0;
  await assert.rejects(
    generateQuestion({ chat: async () => { calls += 1; return 'not a question'; } }, { topic: 'React', difficulty: 'easy' }),
    (error) => error.code === 'INVALID_QUESTION' && error.status === 502
  );
  assert.equal(calls, 2);
});
