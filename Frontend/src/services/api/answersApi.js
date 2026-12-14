import { apiClient } from './client';
import { mockAnswersApi } from '../mock/answersApi';
import {
  getLocalAnswer,
  getInterviewSnapshot,
  getInterviewIdMapping,
  listLocalAnswers,
  markAnswerSynced,
  saveLocalAnswer,
} from '../offline/localInterviewStore';
import { GUEST_MODE_KEY } from '../../utils/authStorage';
import { enqueueSyncOperation } from '../offline/syncQueue';
import { evaluateAnswer } from '../offline/localScorer';
import { answerInput, retryAnswerInput } from './requestPayloads';

function isGuest() {
  return localStorage.getItem(GUEST_MODE_KEY) === 'true';
}

function isOffline() {
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

function isMockMode() {
  return import.meta.env.VITE_USE_MOCK === 'true';
}

function useLocalSource() {
  return isGuest() || isOffline() || isMockMode();
}

function isLocalInterview(interviewId) {
  return typeof interviewId === 'string'
    && (interviewId.startsWith('local_') || interviewId.startsWith('mock_'));
}

function shouldFallback(error) {
  return error?.code === 'NETWORK_ERROR' || error?.status >= 500;
}

function assertSynced(remoteInterviewId) {
  if (!String(remoteInterviewId || '').startsWith('local_')) return;
  const error = new Error('This interview has not been synchronized with the server yet.');
  error.code = 'NETWORK_ERROR';
  throw error;
}

async function queueAnswer(interviewId, answer) {
  if (isGuest() || isMockMode()) return;
  const snapshot = await getInterviewSnapshot(interviewId);
  const clientId = snapshot?.interview?.clientId;
  const questionSnapshot = snapshot?.interview?.questions?.[Number(answer.questionIndex)];
  await enqueueSyncOperation('answers.submit', {
    localId: interviewId,
    answers: [{
      ...answer,
      ...(questionSnapshot ? { questionSnapshot } : {}),
    }],
  }, {
    localId: interviewId,
    clientId,
    idempotencyKey: `answers.submit:${clientId || interviewId}:${answer.questionIndex}`,
  });
}

function answerFrom(response) {
  return response.data?.answer || response.data;
}

function answersFrom(response) {
  const payload = response.data;
  const items = Array.isArray(payload) ? payload : payload?.items || payload?.answers || [];
  return { items, pagination: response.pagination || payload?.pagination };
}

function localAnswerId(interviewId, questionIndex) {
  return `${interviewId}-answer-${questionIndex}`;
}

function answerIdForStorage(interviewId, questionIndex, fallbackId) {
  const index = Number(questionIndex);
  return Number.isInteger(index) && index >= 0
    ? localAnswerId(interviewId, index)
    : fallbackId;
}

export const answersApi = {
  async submit(interviewId, payload) {
    if (useLocalSource()) {
      const result = await mockAnswersApi.submit(interviewId, payload);
      if (isOffline() && !isGuest() && !isMockMode()) {
        await queueAnswer(interviewId, result.answer);
        return { ...result, queued: true };
      }
      return result;
    }

    const mappedInterviewId = await getInterviewIdMapping(interviewId);
    if (!mappedInterviewId && isLocalInterview(interviewId)) {
      const result = await mockAnswersApi.submit(interviewId, payload);
      if (interviewId.startsWith('local_')) {
        await queueAnswer(interviewId, result.answer);
        return { ...result, queued: true };
      }
      return result;
    }

    const remoteInterviewId = mappedInterviewId || interviewId;
    const answers = await listLocalAnswers(interviewId);
    const previous = answers.find((answer) => answer.questionIndex === Number(payload.questionIndex));
    const localAnswer = await saveLocalAnswer(interviewId, {
      ...payload,
      id: localAnswerId(interviewId, payload.questionIndex),
      interviewId,
      attempt: (previous?.attempt || 0) + 1,
      createdAt: previous?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    try {
      assertSynced(remoteInterviewId);
      const response = await apiClient.post(
        `/interviews/${encodeURIComponent(remoteInterviewId)}/answers`,
        answerInput(payload),
      );
      const answer = answerFrom(response);
      const saved = await saveLocalAnswer(interviewId, {
        ...localAnswer,
        ...answer,
        serverId: answer.id || answer._id || localAnswer.serverId,
        id: localAnswer.id,
        interviewId,
      });
      await markAnswerSynced(interviewId, localAnswer);
      return { answer: saved, offline: false };
    } catch (error) {
      if (!shouldFallback(error)) throw error;
      const interview = (await getInterviewSnapshot(interviewId))?.interview;
      const question = interview?.questions?.[Number(payload.questionIndex)];
      if (!question) throw error;
      const answer = await saveLocalAnswer(interviewId, {
        ...localAnswer,
        evaluation: evaluateAnswer(question, localAnswer.answerText, {
          difficulty: interview.difficulty,
          category: interview.category,
          style: interview.style,
          language: interview.language,
          voiceMetrics: localAnswer.voiceMetrics,
          status: localAnswer.status,
        }),
      });
      await queueAnswer(interviewId, answer);
      return { answer, offline: true, queued: true };
    }
  },

  async list(interviewId) {
    if (useLocalSource()) return mockAnswersApi.list(interviewId);
    const remoteInterviewId = await getInterviewIdMapping(interviewId) || interviewId;
    try {
      assertSynced(remoteInterviewId);
      const response = await apiClient.get(`/interviews/${encodeURIComponent(remoteInterviewId)}/answers`);
      const result = answersFrom(response);
      const items = await Promise.all(result.items.map((answer) => saveLocalAnswer(interviewId, {
        ...answer,
        serverId: answer.id || answer._id,
        id: answerIdForStorage(interviewId, answer.questionIndex, answer.id || answer._id),
        interviewId,
      })));
      return { ...result, items, offline: false };
    } catch (error) {
      if (!shouldFallback(error)) throw error;
      return { items: await listLocalAnswers(interviewId), offline: true };
    }
  },

  async get(interviewId, answerId) {
    if (useLocalSource()) return mockAnswersApi.get(interviewId, answerId);
    let localAnswer = null;
    try {
      localAnswer = await getLocalAnswer(interviewId, answerId);
    } catch (error) {
      if (error?.code !== 'ANSWER_NOT_FOUND') throw error;
    }
    const serverAnswerId = localAnswer?.serverId || answerId;
    try {
      const response = await apiClient.get(`/answers/${encodeURIComponent(serverAnswerId)}`);
      const responseAnswer = answerFrom(response);
      const answer = await saveLocalAnswer(interviewId, {
        ...responseAnswer,
        serverId: responseAnswer.id || responseAnswer._id || serverAnswerId,
        id: localAnswer?.id || answerIdForStorage(
          interviewId,
          responseAnswer.questionIndex,
          responseAnswer.id || responseAnswer._id || serverAnswerId,
        ),
        interviewId,
      });
      return { answer, offline: false };
    } catch (error) {
      if (!shouldFallback(error)) throw error;
      return { answer: await getLocalAnswer(interviewId, answerId), offline: true };
    }
  },

  async evaluate(interviewId) {
    if (useLocalSource()) return mockAnswersApi.evaluate(interviewId);
    const remoteInterviewId = await getInterviewIdMapping(interviewId) || interviewId;
    try {
      assertSynced(remoteInterviewId);
      const response = await apiClient.post(`/interviews/${encodeURIComponent(remoteInterviewId)}/evaluate`);
      return { ...(response.data || {}), offline: false };
    } catch (error) {
      if (!shouldFallback(error)) throw error;
      return mockAnswersApi.evaluate(interviewId);
    }
  },

  async retry(interviewId, answerId, payload = {}) {
    if (useLocalSource()) {
      const result = await mockAnswersApi.retry(interviewId, answerId, payload);
      if (isOffline() && !isGuest() && !isMockMode()) await queueAnswer(interviewId, result.answer);
      return result;
    }
    let previousAnswer = null;
    try {
      previousAnswer = await getLocalAnswer(interviewId, answerId);
    } catch (error) {
      if (error?.code !== 'ANSWER_NOT_FOUND') throw error;
    }
    const serverAnswerId = previousAnswer?.serverId || answerId;
    try {
      const response = await apiClient.post(
        `/answers/${encodeURIComponent(serverAnswerId)}/retry`,
        retryAnswerInput(payload),
      );
      const responseAnswer = answerFrom(response);
      const answer = await saveLocalAnswer(interviewId, {
        ...previousAnswer,
        ...responseAnswer,
        serverId: responseAnswer.id || responseAnswer._id || previousAnswer?.serverId || answerId,
        id: previousAnswer?.id || answerIdForStorage(
          interviewId,
          payload.questionIndex ?? responseAnswer.questionIndex,
          answerId,
        ),
        interviewId,
      });
      return {
        answer,
        previousEvaluation: response.data?.previousEvaluation
          || response.data?.previous?.evaluation
          || previousAnswer?.evaluation,
        offline: false,
      };
    } catch (error) {
      if (!shouldFallback(error)) throw error;
      const result = await mockAnswersApi.retry(interviewId, answerId, payload);
      await queueAnswer(interviewId, result.answer);
      return { ...result, offline: true, queued: true };
    }
  },
};
