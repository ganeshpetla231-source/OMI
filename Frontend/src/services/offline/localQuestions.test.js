import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import seedQuestions from '../../assets/seed/questions.en.json';
import communicationQuestions from '../../assets/seed/questions.communication.en.json';
import questionBankQuestions from '../../assets/seed/questions.bank.en.json';

describe('local question cache', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ships at least 60 complete questions across all five categories', () => {
    expect(seedQuestions.length).toBeGreaterThanOrEqual(60);
    expect(new Set(seedQuestions.map((question) => question.category))).toEqual(new Set([
      'hr', 'technical', 'general', 'communication', 'coding',
    ]));
    seedQuestions.forEach((question) => {
      expect(question).toMatchObject({
        id: expect.any(String),
        text: expect.any(String),
        jobRole: expect.any(String),
        difficulty: expect.any(String),
        language: 'en',
        skill: expect.any(String),
        tags: expect.any(Array),
        expectedAnswer: expect.any(String),
        keywords: expect.any(Array),
        evaluationCriteria: expect.any(Array),
        timeLimitSeconds: expect.any(Number),
        isActive: true,
      });
    });
  });

  it('ships ten unique, fully specified questions for each bank skill', async () => {
    const skillNames = [...new Set(questionBankQuestions.map((question) => question.skill))];
    expect(skillNames).toHaveLength(13);

    for (const skill of skillNames) {
      const questions = questionBankQuestions.filter((question) => question.skill === skill);
      expect(questions).toHaveLength(10);
      expect(questions.filter((question) => question.difficulty === 'easy')).toHaveLength(4);
      expect(questions.filter((question) => question.difficulty === 'medium')).toHaveLength(3);
      expect(questions.filter((question) => question.difficulty === 'hard')).toHaveLength(3);
      questions.forEach((question) => {
        expect(question).toMatchObject({
          id: expect.any(String),
          question: question.text,
          role: question.jobRole,
          sampleAnswer: expect.any(String),
          keyPoints: expect.any(Array),
          followUps: expect.any(Array),
        });
        expect(question.text.length).toBeGreaterThan(10);
        expect(question.language).toBe('en');
        expect(['hr', 'technical', 'general', 'communication', 'coding']).toContain(question.category);
        expect(['easy', 'medium', 'hard']).toContain(question.difficulty);
        expect(question.tags.length).toBeGreaterThanOrEqual(2);
        expect(question.tags.length).toBeLessThanOrEqual(4);
        expect(question.keyPoints.length).toBeGreaterThanOrEqual(3);
        expect(question.keyPoints.length).toBeLessThanOrEqual(5);
        expect(question.followUps.length).toBeGreaterThanOrEqual(1);
        expect(question.followUps.length).toBeLessThanOrEqual(2);
        const answerSentences = question.sampleAnswer.match(/[.!?](?:\s|$)/gu) || [];
        expect(answerSentences.length).toBeGreaterThanOrEqual(3);
        expect(answerSentences.length).toBeLessThanOrEqual(6);
      });
    }

    expect(new Set(questionBankQuestions.map((question) => question.id)).size).toBe(questionBankQuestions.length);
    expect(new Set(questionBankQuestions.map((question) => question.text)).size).toBe(questionBankQuestions.length);
  });

  it('seeds IndexedDB on first use and filters cached questions locally', async () => {
    const { initializeQuestionCache, listLocalQuestions, getLocalCategories } = await import('./localQuestions');
    await initializeQuestionCache();

    const result = await listLocalQuestions({ category: 'coding', language: 'en', page: 1, limit: 3 });
    expect(result.items).toHaveLength(3);
    expect(result.pagination.total).toBeGreaterThanOrEqual(12);
    expect(result.items.every((question) => question.category === 'coding')).toBe(true);
    expect(await getLocalCategories()).toEqual(['coding', 'communication', 'general', 'hr', 'technical']);
  });

  it('filters a bank question by skill, difficulty, role, category, and language together', async () => {
    const { listLocalQuestions, getLocalSkills } = await import('./localQuestions');
    const expected = questionBankQuestions.find((question) => question.skill === 'JavaScript' && question.difficulty === 'medium');
    const filterValues = {
      skill: expected.skill,
      difficulty: expected.difficulty,
      jobRole: expected.jobRole,
      category: expected.category,
      language: expected.language,
    };
    const result = await listLocalQuestions({ ...filterValues, limit: 100 });

    expect(result.items).toContainEqual(expect.objectContaining({ id: expected.id }));
    expect(await getLocalSkills()).toEqual(expect.arrayContaining([...new Set(questionBankQuestions.map((question) => question.skill))]));
    for (const [field, value] of Object.entries(filterValues)) {
      const filtered = await listLocalQuestions({ [field]: value, limit: 100 });
      expect(filtered.items).toContainEqual(expect.objectContaining({ id: expected.id }));
    }
  });

  it('has local questions for each language filter', async () => {
    const { listLocalQuestions } = await import('./localQuestions');

    for (const language of ['en', 'te', 'hi']) {
      const result = await listLocalQuestions({ language, limit: 100 });
      expect(result.pagination.total).toBeGreaterThan(0);
    }
  });

  it('provides local communication practice questions for each drill', async () => {
    const { listLocalQuestions } = await import('./localQuestions');
    const result = await listLocalQuestions({ category: 'communication', language: 'en', page: 1, limit: 100 });
    const tags = result.items.flatMap((question) => question.tags);

    expect(result.items.length).toBeGreaterThanOrEqual(45);
    expect(communicationQuestions).toHaveLength(30);
    expect(tags).toEqual(expect.arrayContaining([
      'practice:intro',
      'practice:star',
      'practice:filler',
      'practice:pace',
    ]));
  });

  it('keeps the question cache cleared across subsequent reads', async () => {
    const { clearLocalQuestionCache, listLocalQuestions } = await import('./localQuestions');
    await listLocalQuestions({ category: 'communication', page: 1, limit: 10 });

    await clearLocalQuestionCache();

    await expect(listLocalQuestions({ category: 'communication', page: 1, limit: 10 })).resolves.toMatchObject({
      items: [],
      pagination: { total: 0 },
    });
  });

  it('removes old role-labeled seed copies while upgrading the cached bank', async () => {
    const { putRecord, getAllRecords } = await import('./db');
    await putRecord('questions', {
      id: 'legacy-role-copy',
      source: 'seed',
      text: 'What does idempotency mean in an API? Consider this for the Java Developer role.',
    });
    await putRecord('meta', { key: 'seedVersion', value: 5 });

    const { initializeQuestionCache } = await import('./localQuestions');
    await initializeQuestionCache();

    const questions = await getAllRecords('questions');
    expect(questions.some((item) => item.id === 'legacy-role-copy')).toBe(false);
    expect(questions.filter((item) => item.skill === 'API Design' && /idempotency/i.test(item.text))).toHaveLength(1);
  });

  it('uses seeded categories and roles when cached taxonomy lists are empty', async () => {
    const {
      cacheQuestionOptions,
      getLocalCategories,
      getLocalRoles,
      initializeQuestionCache,
    } = await import('./localQuestions');
    await initializeQuestionCache();
    await cacheQuestionOptions('categories', []);
    await cacheQuestionOptions('roles:technical', []);

    expect(await getLocalCategories()).toEqual(['coding', 'communication', 'general', 'hr', 'technical']);
    expect(await getLocalRoles('technical')).toEqual(expect.arrayContaining(['Frontend Developer', 'Software Engineer']));
  });

  it('persists questions received from successful requests for later offline reads', async () => {
    const { cacheQuestions, getLocalQuestionById } = await import('./localQuestions');
    const question = { ...seedQuestions[0], id: 'api-cached-question', text: 'Cached question from network' };

    await cacheQuestions([question]);

    await expect(getLocalQuestionById(question.id)).resolves.toMatchObject({ text: question.text });
  });
});
