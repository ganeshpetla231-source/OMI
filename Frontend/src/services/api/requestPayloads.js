const answerFields = [
  'questionId',
  'answerText',
  'status',
  'source',
  'timeTakenSeconds',
  'voiceMetrics',
];

const retryAnswerFields = [
  'answerText',
  'status',
  'source',
  'timeTakenSeconds',
  'voiceMetrics',
];

const interviewCreateFields = [
  'duration',
  'questionCount',
  'category',
  'difficulty',
  'language',
  'jobRole',
  'skill',
  'skills',
  'preferredQuestionId',
  'mode',
  'style',
  'noteId',
  'resumeId',
];

export function answerInput(payload = {}) {
  return Object.fromEntries(answerFields
    .filter((field) => Object.prototype.hasOwnProperty.call(payload, field))
    .map((field) => [field, payload[field]]));
}

export function interviewCreateInput(payload = {}) {
  return Object.fromEntries(interviewCreateFields
    .filter((field) => payload[field] !== undefined)
    .map((field) => [field, payload[field]]));
}

export function interviewUpdateInput(payload = {}) {
  return Object.fromEntries(['currentIndex', 'elapsedSeconds']
    .filter((field) => payload[field] !== undefined)
    .map((field) => [field, payload[field]]));
}

export function interviewPauseInput(payload = {}) {
  return Object.fromEntries(['elapsedSeconds']
    .filter((field) => payload[field] !== undefined)
    .map((field) => [field, payload[field]]));
}

export function retryAnswerInput(payload = {}) {
  return Object.fromEntries(retryAnswerFields
    .filter((field) => Object.prototype.hasOwnProperty.call(payload, field))
    .map((field) => [field, payload[field]]));
}

export function interviewCompletionInput(payload = {}) {
  return Object.prototype.hasOwnProperty.call(payload, 'clientEvaluation')
    ? { clientEvaluation: payload.clientEvaluation }
    : {};
}
