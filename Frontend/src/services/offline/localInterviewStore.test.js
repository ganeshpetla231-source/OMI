import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

describe('local interview store', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubEnv('VITE_USE_MOCK', 'true');
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `interview-test-${id += 1}` });
    localStorage.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('persists interview snapshots, answers, and queued network submissions', async () => {
    const store = await import('./localInterviewStore');
    const interview = { id: 'remote-1', status: 'in_progress', questions: [] };
    const answer = { questionIndex: 0, answerText: 'A saved response', status: 'answered' };

    await store.saveInterviewSnapshot({
      interview,
      answers: { '0': answer },
      currentIndex: 0,
      elapsedSeconds: 42,
      questionElapsedSeconds: 8,
    });
    await store.saveLocalAnswer(interview.id, answer);
    await store.queueAnswerForSync(interview.id, answer);
    const { enqueueSyncOperation } = await import('./syncQueue');
    await enqueueSyncOperation('answers.submit', { answers: [answer] }, {
      localId: interview.id,
      idempotencyKey: `answers.submit:${interview.id}:0`,
    });

    await expect(store.getInterviewSnapshot(interview.id)).resolves.toMatchObject({
      interview,
      answers: { '0': answer },
      elapsedSeconds: 42,
      questionElapsedSeconds: 8,
    });
    await expect(store.listLocalAnswers(interview.id)).resolves.toMatchObject([
      expect.objectContaining({ answerText: 'A saved response', interviewId: interview.id }),
    ]);
    await expect(store.listQueuedAnswers()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({
        answerText: 'A saved response',
        type: 'answers.submit',
        localId: interview.id,
      }),
      expect.objectContaining({
        id: `answers.submit:${interview.id}:0`,
        payload: { answers: [expect.objectContaining({ answerText: 'A saved response' })] },
      }),
    ]));

    await store.markAnswerSynced(interview.id, answer);
    await expect(store.listQueuedAnswers()).resolves.toEqual([]);
  });

  it('completes a 30-question mock interview with questions appended one at a time', async () => {
    const { mockInterviewsApi } = await import('../mock/interviewsApi');
    const { mockAnswersApi } = await import('../mock/answersApi');
    const interview = await mockInterviewsApi.create({
      category: 'general',
      jobRole: 'Any role',
      difficulty: 'beginner',
      language: 'en',
      duration: 15,
      questionCount: 5,
      mode: 'text',
      style: 'standard',
      practiceType: 'practice',
      source: 'bank',
    });
    await mockInterviewsApi.start(interview.id);
    expect(interview.questions).toHaveLength(1);

    let activeInterview = interview;
    for (let questionIndex = 0; questionIndex < 30; questionIndex += 1) {
      const question = activeInterview.questions[questionIndex];
      await mockAnswersApi.submit(interview.id, {
        questionId: question.questionId,
        questionIndex,
        answerText: question.keywords.join(' '),
        status: 'answered',
        source: 'text',
        timeTakenSeconds: 30,
      });
      if (questionIndex < 29) {
        activeInterview = await mockInterviewsApi.nextQuestion(interview.id, { afterQuestionIndex: questionIndex });
      }
    }

    const completed = await mockInterviewsApi.complete(interview.id, { elapsedSeconds: 150 });
    expect(completed).toMatchObject({ status: 'completed', elapsedSeconds: 150, questionCount: 30 });
    expect(completed.questions).toHaveLength(30);
    expect(completed.totalScore).toBeGreaterThan(0);
    expect(completed.totalScore).toBeLessThan(100);
    await expect(mockAnswersApi.list(interview.id)).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ status: 'answered' })]),
    });

  });

  it('varies general interview questions after the matching bank is exhausted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Local question service is unavailable.')));
    const store = await import('./localInterviewStore');
    const interview = await store.createLocalInterview({
      category: 'general',
      jobRole: 'Any role',
      difficulty: 'beginner',
      language: 'en',
      source: 'bank',
    });
    await store.saveInterviewSnapshot({
      interview: { ...interview, status: 'in_progress' },
      answers: {},
      currentIndex: 0,
    });

    let updated = interview;
    for (let questionIndex = 0; questionIndex < 7; questionIndex += 1) {
      updated = await store.appendLocalInterviewQuestion(interview.id, questionIndex);
    }

    expect(updated.questions).toHaveLength(8);
    expect(new Set(updated.questions.map((question) => question.text)).size).toBe(8);
    expect(updated.questions.every((question) => !/\(scenario\s+\d+\)/iu.test(question.text))).toBe(true);
  });

  it('uses the selected seeded question for a one-question communication drill', async () => {
    const { mockInterviewsApi } = await import('../mock/interviewsApi');
    const interview = await mockInterviewsApi.create({
      category: 'communication',
      jobRole: 'Any role',
      difficulty: 'beginner',
      language: 'en',
      duration: 5,
      questionCount: 1,
      mode: 'text',
      style: 'friendly',
      practiceType: 'practice',
      source: 'bank',
      skills: ['STAR method'],
      preferredQuestionId: 'seed-communication-star-01',
    });

    expect(interview.questions).toHaveLength(1);
    expect(interview.questions[0]).toMatchObject({
      questionId: 'seed-communication-star-01',
      skill: 'STAR method',
    });
  });

  it('uses local Ollama follow-ups grounded in an active-listening story and the previous answer', async () => {
    const requests = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          question: requests.length === 1
            ? 'What did the customer report about the problem?'
            : 'Who helped verify that the fix worked?',
        }),
      };
    }));
    const store = await import('./localInterviewStore');
    const interview = await store.createLocalInterview({
      category: 'communication',
      jobRole: 'Any role',
      difficulty: 'beginner',
      language: 'en',
      skills: ['Active listening'],
      source: 'bank',
    });
    await store.saveInterviewSnapshot({
      interview: { ...interview, status: 'in_progress' },
      answers: { '0': { answerText: 'The client noticed that yesterday’s figures were still shown.' } },
      currentIndex: 0,
    });

    const updated = await store.appendLocalInterviewQuestion(interview.id, 0);

    expect(updated.questions).toHaveLength(2);
    expect(updated.questions[0].text).toContain('Listen to this short story:');
    expect(updated.questions[1].text).toContain('Listen to this short story:');
    expect(updated.questions[1].text).toContain('Who helped verify that the fix worked?');
    expect(requests[0].activityType).toBe('active-listening');
    expect(requests[1].previousAnswer).toContain('yesterday');
    expect(requests[1].sourceText).toBe(requests[0].sourceText);
    expect(requests[1].askedQuestions).toContain('What did the customer report about the problem?');
    expect(updated.questions[1].text).not.toMatch(/scenario\s+\d+/iu);
  });

  it('avoids questions from recent communication sessions when using the offline bank', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Local Ollama is unavailable.')));
    const store = await import('./localInterviewStore');
    const { listLocalQuestions } = await import('./localQuestions');
    const recent = await listLocalQuestions({
      category: 'communication',
      jobRole: 'Any role',
      difficulty: 'beginner',
      skill: 'Clarity',
      page: 1,
      limit: Number.MAX_SAFE_INTEGER,
    });
    await store.saveInterviewSnapshot({
      interview: {
        id: 'local_recent_communication',
        category: 'communication',
        updatedAt: new Date().toISOString(),
        questions: recent.items.map((question) => ({ questionId: question.id, text: question.text })),
      },
    });

    const interview = await store.createLocalInterview({
      category: 'communication',
      jobRole: 'Any role',
      difficulty: 'beginner',
      language: 'en',
      skills: ['Clarity'],
      source: 'bank',
    });

    expect(recent.items.length).toBeGreaterThan(0);
    expect(recent.items.some((question) => question.text === interview.questions[0].text)).toBe(false);
    expect(interview.questions[0].text).not.toMatch(/scenario\s+\d+/iu);
  });
});
