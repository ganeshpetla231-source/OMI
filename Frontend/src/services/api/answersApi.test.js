import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './client';
import { answersApi } from './answersApi';
import { mockAnswersApi } from '../mock/answersApi';
import {
  getInterviewSnapshot,
  getLocalAnswer,
  listLocalAnswers,
  saveLocalAnswer,
} from '../offline/localInterviewStore';
import { enqueueSyncOperation } from '../offline/syncQueue';

vi.mock('./client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}));

vi.mock('../mock/answersApi', () => ({
  mockAnswersApi: { submit: vi.fn(), list: vi.fn(), get: vi.fn(), evaluate: vi.fn(), retry: vi.fn() },
}));

vi.mock('../offline/localInterviewStore', () => ({
  getLocalAnswer: vi.fn(),
  getInterviewSnapshot: vi.fn(),
  getInterviewIdMapping: vi.fn().mockResolvedValue(null),
  listLocalAnswers: vi.fn().mockResolvedValue([]),
  markAnswerSynced: vi.fn().mockResolvedValue(undefined),
  saveLocalAnswer: vi.fn(async (interviewId, answer) => ({ ...answer, interviewId })),
}));

vi.mock('../offline/syncQueue', () => ({
  enqueueSyncOperation: vi.fn().mockResolvedValue(undefined),
}));

describe('answersApi', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    vi.stubEnv('VITE_USE_MOCK', 'false');
    vi.clearAllMocks();
    saveLocalAnswer.mockImplementation(async (interviewId, answer) => ({ ...answer, interviewId }));
    getLocalAnswer.mockRejectedValue(Object.assign(new Error('Answer not found.'), { code: 'ANSWER_NOT_FOUND' }));
    getInterviewSnapshot.mockResolvedValue({
      interview: {
        id: 'remote-1',
        clientId: 'client-1',
        status: 'in_progress',
        difficulty: 'beginner',
        category: 'general',
        questions: [{
          questionId: 'question-1',
          text: 'Describe a challenge.',
          expectedAnswer: 'Describe the action and result.',
          keywords: ['action', 'result'],
          difficulty: 'beginner',
        }],
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    vi.unstubAllEnvs();
  });

  it('stores a local answer and queues it when submission loses the network', async () => {
    apiClient.post.mockRejectedValue(Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' }));
    const payload = {
      questionId: 'question-1',
      questionIndex: 0,
      answerText: 'A complete answer',
      status: 'answered',
      source: 'text',
      timeTakenSeconds: 14,
    };

    await expect(answersApi.submit('remote-1', payload)).resolves.toMatchObject({
      answer: { answerText: payload.answerText, questionIndex: 0 },
      offline: true,
      queued: true,
    });
    expect(apiClient.post).toHaveBeenCalledWith('/interviews/remote-1/answers', {
      questionId: payload.questionId,
      answerText: payload.answerText,
      status: payload.status,
      source: payload.source,
      timeTakenSeconds: payload.timeTakenSeconds,
    });
    expect(saveLocalAnswer).toHaveBeenCalledWith('remote-1', expect.objectContaining({ answerText: payload.answerText }));
    expect(enqueueSyncOperation).toHaveBeenCalledWith('answers.submit', expect.objectContaining({
      localId: 'remote-1',
      answers: [expect.objectContaining({ answerText: payload.answerText, evaluation: expect.any(Object) })],
    }), expect.objectContaining({ localId: 'remote-1' }));
  });

  it('submits answers locally and queues them until a local interview is synced', async () => {
    const answer = { questionIndex: 0, answerText: 'A complete answer', status: 'answered' };
    mockAnswersApi.submit.mockResolvedValue({ answer, offline: true });

    await expect(answersApi.submit('local_interview-1', {
      questionId: 'question-1',
      questionIndex: 0,
      answerText: answer.answerText,
      status: answer.status,
    })).resolves.toMatchObject({ answer, queued: true });

    expect(mockAnswersApi.submit).toHaveBeenCalledWith('local_interview-1', expect.objectContaining({
      answerText: answer.answerText,
      status: answer.status,
    }));
    expect(apiClient.post).not.toHaveBeenCalled();
    expect(enqueueSyncOperation).toHaveBeenCalledWith('answers.submit', expect.objectContaining({
      localId: 'local_interview-1',
      answers: [expect.objectContaining({
        ...answer,
        questionSnapshot: expect.objectContaining({ questionId: 'question-1' }),
      })],
    }), expect.any(Object));
  });

  it('uses local answers for an unsynchronized interview instead of calling the server', async () => {
    listLocalAnswers.mockResolvedValue([{ questionIndex: 0, answerText: 'Saved locally' }]);
    mockAnswersApi.evaluate.mockResolvedValue({ totalScore: 0, offline: true });

    await expect(answersApi.list('local_interview-1')).resolves.toMatchObject({
      items: [{ answerText: 'Saved locally' }],
      offline: true,
    });
    await expect(answersApi.evaluate('local_interview-1')).resolves.toMatchObject({
      totalScore: 0,
      offline: true,
    });

    expect(apiClient.get).not.toHaveBeenCalled();
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it('does not queue server validation failures as offline submissions', async () => {
    apiClient.post.mockRejectedValue(Object.assign(new Error('Invalid answer'), { code: 'API_ERROR', status: 400 }));

    await expect(answersApi.submit('remote-1', {
      questionId: 'question-1',
      questionIndex: 0,
      answerText: 'Answer',
      status: 'answered',
    })).rejects.toMatchObject({ status: 400 });
    expect(enqueueSyncOperation).not.toHaveBeenCalled();
  });

  it('keeps the backend answer ID when caching a successful submission', async () => {
    apiClient.post.mockResolvedValue({
      data: { answer: { id: 'server-answer-1', questionIndex: 0, answerText: 'A complete answer' } },
    });

    await expect(answersApi.submit('remote-1', {
      questionId: 'question-1',
      questionIndex: 0,
      answerText: 'A complete answer',
      status: 'answered',
    })).resolves.toMatchObject({
      answer: { id: 'remote-1-answer-0', serverId: 'server-answer-1' },
      offline: false,
    });
  });

  it('fetches a saved answer from the backend answer resource', async () => {
    apiClient.get.mockResolvedValue({ data: { answer: { id: 'server-answer-1', questionIndex: 0 } } });

    await expect(answersApi.get('remote-1', 'server-answer-1')).resolves.toMatchObject({
      answer: { id: 'remote-1-answer-0', serverId: 'server-answer-1' },
      offline: false,
    });
    expect(apiClient.get).toHaveBeenCalledWith('/answers/server-answer-1');
  });

  it('retries the backend answer resource using its server ID', async () => {
    getLocalAnswer.mockResolvedValue({
      id: 'remote-1-answer-0',
      serverId: 'server-answer-1',
      questionIndex: 0,
      answerText: 'Previous answer',
    });
    apiClient.post.mockResolvedValue({
      data: {
        answer: { id: 'server-answer-1', questionIndex: 0, answerText: 'Revised answer', evaluation: { score: 80 } },
        previous: { evaluation: { score: 40 } },
      },
    });

    await expect(answersApi.retry('remote-1', 'remote-1-answer-0', {
      questionIndex: 0,
      answerText: 'Revised answer',
    })).resolves.toMatchObject({
      answer: { id: 'remote-1-answer-0', serverId: 'server-answer-1', evaluation: { score: 80 } },
      previousEvaluation: { score: 40 },
      offline: false,
    });
    expect(apiClient.post).toHaveBeenCalledWith('/answers/server-answer-1/retry', {
      answerText: 'Revised answer',
    });
  });

  it('retries through the contract answer route and sends only answer fields', async () => {
    getLocalAnswer.mockResolvedValue({
      id: 'remote-1-answer-0',
      serverId: 'answer-server-id',
      questionIndex: 0,
      evaluation: { score: 40 },
    });
    apiClient.post.mockResolvedValue({
      data: {
        answer: { id: 'answer-retry-id', questionIndex: 0, answerText: 'A better answer' },
        previous: { evaluation: { score: 40 } },
      },
    });

    const result = await answersApi.retry('remote-1', 'remote-1-answer-0', {
      questionId: 'question-1',
      questionIndex: 0,
      answerText: 'A better answer',
      status: 'answered',
      source: 'text',
      internalFlag: true,
    });

    expect(apiClient.post).toHaveBeenCalledWith('/answers/answer-server-id/retry', {
      answerText: 'A better answer',
      status: 'answered',
      source: 'text',
    });
    expect(result).toMatchObject({ answer: { answerText: 'A better answer' }, offline: false });
  });

  it('evaluates an interview without sending a request body', async () => {
    apiClient.post.mockResolvedValue({ data: { totalScore: 80 } });

    await answersApi.evaluate('remote-1');

    expect(apiClient.post).toHaveBeenCalledWith('/interviews/remote-1/evaluate');
  });
});
