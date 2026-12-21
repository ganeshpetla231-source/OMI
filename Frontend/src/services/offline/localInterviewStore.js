import { getAllRecords, getRecord, putRecord, deleteRecord } from './db';
import { listLocalQuestions, randomLocalQuestions } from './localQuestions';
import { generateQuestionsFromNote, generateQuestionsFromResume } from './notesProcessor';
import { localServiceRequest, localSpeechApiBase } from '../localSpeechApi';

const RECENT_SESSION_LIMIT = 12;
const RECENT_QUESTION_LIMIT = 100;
const ACTIVE_LISTENING_STORIES = [
  {
    id: 'dashboard-delay',
    text: "On Tuesday, Priya was preparing a client demo for Friday. On Wednesday morning, the client reported that the dashboard showed yesterday's figures. Priya told her manager, paused new feature work, and traced the issue to a delayed data refresh. She shared a revised demo time, then worked with an analyst to verify the fix. On Thursday afternoon, she sent the client a screenshot of the corrected data and offered a short preview call.",
    questions: [
      'What problem did the client notice in the dashboard?',
      'What work did Priya pause after hearing about the problem?',
      'Who helped Priya verify the fix?',
      'What did Priya offer the client on Thursday afternoon?',
      'Why did Priya share a revised demo time?',
    ],
  },
  {
    id: 'clinic-reminder',
    text: 'At a neighborhood clinic, Omar noticed that several patients were missing follow-up appointments. He asked the receptionist what patients found confusing and learned that reminders used unfamiliar medical terms. Omar drafted a shorter message with the appointment date, location, and a phone number for questions. The clinic tested it for two weeks and saw more patients confirm their visits. Omar then asked staff to review the wording before using it for every department.',
    questions: [
      'What had Omar noticed about the follow-up appointments?',
      'What did the receptionist say was confusing?',
      'Which details did Omar put in the new reminder?',
      'How long did the clinic test the shorter message?',
      'What did Omar ask staff to do before wider use?',
    ],
  },
  {
    id: 'warehouse-labels',
    text: 'During a busy shift, Lena saw that two boxes had similar labels and were placed on the wrong cart. She stopped the next cart from leaving, checked the order numbers with a coworker, and moved both boxes to the correct locations. Lena told the shift lead what happened and suggested adding a large color mark to the labels. The team tried the change on one aisle and reviewed the results at the end of the week.',
    questions: [
      'What made Lena realize the boxes might be on the wrong cart?',
      'What did Lena do before the next cart left?',
      'Who checked the order numbers with Lena?',
      'What change did Lena suggest for the labels?',
      'When did the team review the trial results?',
    ],
  },
  {
    id: 'community-event',
    text: 'A community group planned an outdoor reading event for Saturday. On Friday, the forecast changed to heavy rain. Mei contacted the library about using its meeting room, asked volunteers to move the book tables indoors, and sent families a message with the new entrance. One volunteer could not attend, so Mei paired two shorter shifts to cover the welcome desk. The event started on time, and the group kept the same reading schedule.',
    questions: [
      'What changed about the weather forecast?',
      'Where did Mei arrange to hold the event?',
      'What information did Mei send to families?',
      'How did Mei cover the welcome desk?',
      'Which part of the event plan stayed the same?',
    ],
  },
];

const COMMUNICATION_FALLBACKS = [
  'What is one sign that a listener needs more context before making a decision?',
  'How would you bring a conversation back to its purpose when it starts to drift?',
  'Which detail would you include first when explaining an unexpected change to a team?',
  'How do you check that a quiet participant has had a fair chance to contribute?',
  'What helps you decide whether to ask another question or offer a solution?',
  'How would you make a complex update easier to remember after a meeting?',
  'What would you do when a person agrees in the moment but does not follow through?',
  'How can you show empathy while still being clear about a boundary?',
  'What makes a follow-up message useful after a difficult conversation?',
  'How would you respond if a listener focused on a minor detail and missed the main point?',
  'What would you ask to understand why a proposed change concerns someone?',
  'How do you make a message clear when people need different levels of detail?',
];

const GENERAL_FALLBACKS = [
  'Tell me about yourself and what you are looking for in your next role.',
  'Describe a time you had to learn something new quickly. How did you do it?',
  'Tell me about a mistake you made and what you changed afterwards.',
  'How do you handle feedback that you disagree with?',
  'Describe a time you worked with someone whose style was very different from yours.',
  'What is one achievement you are proud of, and what was your role in it?',
  'How do you keep track of deadlines when you are working on several things at once?',
  'Tell me about a time you had to explain a difficult idea to someone new to the topic.',
  'Describe a situation where you took initiative without being asked.',
  'How would you handle a teammate who is not completing their share of the work?',
  'What do you do when you are stuck on a problem and cannot find the answer?',
  'Tell me about a goal you set for yourself and how you reached it.',
  'Describe a time you had to make a decision with incomplete information.',
  'How do you stay motivated when a task is repetitive or slow?',
  'Tell me about a time you helped someone else succeed.',
  'What would you do in your first month in this role?',
  'Describe a time you had to change your plan because something unexpected happened.',
  'Why should we choose you over other candidates with similar skills?',
  'Where do you see yourself in three years, and how are you preparing for it?',
  'What questions would you ask your manager on your first day?',
];

const QUESTION_STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'could', 'describe', 'does', 'from', 'have', 'into',
  'more', 'should', 'that', 'their', 'them', 'there', 'these', 'they', 'this', 'what',
  'when', 'where', 'which', 'while', 'with', 'would', 'your', 'and', 'are', 'for', 'the',
  'was', 'were', 'you', 'how', 'who', 'why', 'one', 'someone', 'something',
]);

function createId(prefix = '') {
  const uuid = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}${uuid}`;
}

function toQuestionSnapshot(question) {
  return {
    questionId: question.id || question.questionId,
    text: question.text,
    expectedAnswer: question.expectedAnswer || '',
    keywords: question.keywords || [],
    evaluationCriteria: question.evaluationCriteria || [],
    timeLimitSeconds: question.timeLimitSeconds,
    skill: question.skill,
    difficulty: question.difficulty,
    source: question.source || 'bank',
  };
}

function createTemplateQuestion(payload, index) {
  const skill = payload.skills?.[index % Math.max(1, payload.skills.length)] || payload.skill || payload.category;
  return {
    questionId: `template-${payload.category || 'general'}-${index + 1}`,
    text: `Describe how you would approach a ${skill} challenge and measure the result (scenario ${index + 1}).`,
    expectedAnswer: 'Explain the context, your approach, the actions you took, and the outcome.',
    keywords: ['approach', 'action', 'result'],
    evaluationCriteria: ['Explain a clear approach', 'Describe the outcome'],
    timeLimitSeconds: 120,
    skill,
    difficulty: payload.difficulty || 'beginner',
    source: 'template',
  };
}

function normalizedQuestion(text) {
  return String(text || '').toLocaleLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

function questionTokens(text) {
  return new Set(normalizedQuestion(text).split(' ')
    .filter((word) => word.length > 2 && !QUESTION_STOP_WORDS.has(word)));
}

function similarQuestion(candidate, previousQuestions) {
  const candidateNormalized = normalizedQuestion(candidate);
  const candidateTokens = questionTokens(candidate);
  return previousQuestions.some((previous) => {
    const previousNormalized = normalizedQuestion(previous);
    if (!candidateNormalized || !previousNormalized) return false;
    if (candidateNormalized === previousNormalized) return true;
    const previousTokens = questionTokens(previous);
    const shared = [...candidateTokens].filter((word) => previousTokens.has(word)).length;
    const smallerSet = Math.min(candidateTokens.size, previousTokens.size);
    const totalSet = candidateTokens.size + previousTokens.size - shared;
    return shared >= 4 && (
      shared / Math.max(1, smallerSet) >= 0.8
      || shared / Math.max(1, totalSet) >= 0.65
    );
  });
}

function questionWithoutStory(question, story) {
  if (!story) return question.text;
  const prefix = `Listen to this short story:\n${story.text}\n\n`;
  return question.text.startsWith(prefix) ? question.text.slice(prefix.length) : question.text;
}

async function getRecentQuestionTexts(excludeInterviewId) {
  const snapshots = (await getAllRecords('interviews'))
    .filter((snapshot) => snapshot.interview?.id && snapshot.interview.id !== excludeInterviewId)
    .sort((left, right) => String(right.interview.updatedAt || right.interview.createdAt || right.savedAt)
      .localeCompare(String(left.interview.updatedAt || left.interview.createdAt || left.savedAt)))
    .slice(0, RECENT_SESSION_LIMIT);
  const questions = [];
  for (const snapshot of snapshots) {
    const story = snapshot.interview.activity?.story;
    for (const question of [...(snapshot.interview.questions || [])].reverse()) {
      if (question?.text) questions.push(questionWithoutStory(question, story));
      if (questions.length >= RECENT_QUESTION_LIMIT) return questions;
    }
  }
  return questions;
}

async function requestLocalCommunicationQuestion({
  topic,
  difficulty,
  language,
  askedQuestions,
  previousAnswer = '',
  activity,
}) {
  if (typeof globalThis.fetch !== 'function') return null;
  const body = {
    topic,
    difficulty,
    language: language || 'en',
    askedQuestions,
    previousAnswer,
    ...(activity ? {
      activityType: activity.type,
      sourceText: activity.story.text,
    } : {}),
  };
  let response;
  try {
    const options = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      options.signal = AbortSignal.timeout(45000);
    }
    response = await localServiceRequest(`${localSpeechApiBase}/questions/generate`, options);
  } catch {
    return null;
  }
  if (response.status === 404 || response.status >= 500) return null;
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result?.error?.message || result?.message || 'Local question generation failed.');
  }
  if (typeof result?.question !== 'string' || !result.question.trim()) {
    throw new Error('The local question service returned an invalid question.');
  }
  return result.question.trim();
}

function createCommunicationRecord(text, interview, source) {
  const skill = interview.skills?.[0] || interview.skill || 'Communication';
  return {
    id: createId('communication_'),
    text,
    expectedAnswer: 'Answer clearly and support your point with a specific detail or example.',
    keywords: [skill, 'clarity', 'example'],
    evaluationCriteria: ['Answer the question directly', 'Use relevant details'],
    timeLimitSeconds: 120,
    skill,
    difficulty: interview.difficulty || 'beginner',
    source,
  };
}

function formatStoryQuestion(story, question) {
  return `Listen to this short story:\n${story.text}\n\n${question}`;
}

async function createCommunicationQuestion(interview, {
  availableQuestions = [],
  askedQuestions = [],
  previousAnswer = '',
  activity = null,
} = {}) {
  const skill = activity ? 'Active listening' : interview.skills?.[0] || interview.skill || 'Communication';
  const generated = await requestLocalCommunicationQuestion({
    topic: skill,
    difficulty: interview.difficulty || 'beginner',
    language: interview.language || 'en',
    askedQuestions,
    previousAnswer,
    activity,
  });
  if (generated && !similarQuestion(generated, askedQuestions)) {
    const record = createCommunicationRecord(
      activity ? formatStoryQuestion(activity.story, generated) : generated,
      { ...interview, skills: [skill] },
      'ollama',
    );
    return toQuestionSnapshot(record);
  }

  if (activity) {
    const storyQuestion = activity.story.questions.find((question) => !similarQuestion(question, askedQuestions));
    if (storyQuestion) {
      return toQuestionSnapshot(createCommunicationRecord(
        formatStoryQuestion(activity.story, storyQuestion),
        { ...interview, skills: [skill] },
        'active-listening',
      ));
    }
  }

  const preferredSkillQuestions = interview.skills?.length
    ? availableQuestions.filter((question) => interview.skills.includes(question.skill))
    : [];
  const candidates = preferredSkillQuestions.length ? preferredSkillQuestions : availableQuestions;
  const candidate = candidates.find((question) => !similarQuestion(question.text, askedQuestions))
    || COMMUNICATION_FALLBACKS.find((question) => !similarQuestion(question, askedQuestions));
  if (!candidate) {
    throw new Error('No distinct offline communication questions remain. Start the local Ollama service to generate more.');
  }
  if (typeof candidate === 'string') {
    return toQuestionSnapshot(createCommunicationRecord(candidate, interview, 'bank'));
  }
  return toQuestionSnapshot(candidate);
}

async function createVariedQuestion(interview, matchingQuestions) {
  const askedTexts = interview.questions.map((question) => question.text);
  const seenIds = new Set(interview.questions.map((question) => question.questionId));
  const unused = (items) => items.filter((question) => (
    question?.text && !seenIds.has(question.id) && !similarQuestion(question.text, askedTexts)
  ));
  const pick = (items) => items[Math.floor(Math.random() * items.length)];

  const filterSteps = [
    null,
    { category: interview.category, difficulty: interview.difficulty, language: interview.language },
    { category: interview.category, language: interview.language },
  ];
  for (const filters of filterSteps) {
    const items = filters
      ? (await listLocalQuestions({ ...filters, page: 1, limit: Number.MAX_SAFE_INTEGER })).items
      : matchingQuestions;
    const candidates = unused(items);
    if (candidates.length) return toQuestionSnapshot(pick(candidates));
  }

  const topic = interview.skills?.[0] || interview.skill || interview.category || 'general';
  let generated = null;
  try {
    const recent = await getRecentQuestionTexts(interview.id);
    generated = await requestLocalCommunicationQuestion({
      topic: String(topic).slice(0, 160),
      difficulty: interview.difficulty || 'beginner',
      language: interview.language || 'en',
      askedQuestions: [...recent, ...askedTexts].map((text) => String(text).slice(0, 500)).slice(-60),
    });
  } catch {
    generated = null;
  }
  if (generated && !similarQuestion(generated, askedTexts)) {
    return toQuestionSnapshot({
      ...createCommunicationRecord(generated, { ...interview, skills: [topic] }, 'ollama'),
      id: createId('generated_'),
      expectedAnswer: 'Explain the context, your approach, the actions you took, and the outcome.',
      keywords: [String(topic), 'approach', 'example', 'result'],
    });
  }

  const fallback = GENERAL_FALLBACKS.filter((text) => !similarQuestion(text, askedTexts));
  if (fallback.length) {
    return toQuestionSnapshot({
      ...createCommunicationRecord(pick(fallback), { ...interview, skills: [topic] }, 'bank'),
      id: createId('general_'),
      expectedAnswer: 'Explain the context, your approach, the actions you took, and the outcome.',
      keywords: ['approach', 'action', 'result'],
    });
  }
  return createTemplateQuestion(interview, interview.questions.length);
}

export async function appendLocalInterviewQuestion(interviewId, afterQuestionIndex) {
  const snapshot = await getInterviewSnapshot(interviewId);
  if (!snapshot?.interview) throw new Error('Interview not found in saved interview data.');
  const interview = snapshot.interview;
  if (!['in_progress', 'paused'].includes(interview.status)) {
    throw new Error('A new question can only be generated for an active interview.');
  }
  if (afterQuestionIndex < interview.questions.length - 1) return interview;
  if (afterQuestionIndex !== interview.questions.length - 1) {
    throw new Error('The current question has not been generated.');
  }

  const filters = {
    category: interview.category,
    jobRole: interview.jobRole,
    difficulty: interview.difficulty,
    language: interview.language,
  };
  const available = await listLocalQuestions({ ...filters, page: 1, limit: Number.MAX_SAFE_INTEGER });
  let next;
  if (interview.category === 'communication') {
    const recent = await getRecentQuestionTexts(interview.id);
    const askedQuestions = [
      ...recent,
      ...interview.questions.map((question) => questionWithoutStory(question, interview.activity?.story)),
    ];
    const answers = await listLocalAnswers(interviewId);
    const savedAnswer = snapshot.answers?.[String(afterQuestionIndex)]
      || answers.find((answer) => Number(answer.questionIndex) === Number(afterQuestionIndex));
    next = await createCommunicationQuestion(interview, {
      availableQuestions: available.items,
      askedQuestions,
      previousAnswer: savedAnswer?.answerText || savedAnswer?.answer || '',
      activity: interview.activity || null,
    });
  } else {
    next = await createVariedQuestion(interview, available.items);
  }
  const updated = {
    ...interview,
    questions: [...interview.questions, next],
    currentIndex: interview.questions.length,
    questionCount: interview.questions.length + 1,
    updatedAt: new Date().toISOString(),
  };
  await saveInterviewSnapshot({ ...snapshot, interview: updated, currentIndex: updated.currentIndex });
  return updated;
}

export async function createLocalInterview(payload, prefix = 'local_') {
  const count = 1;
  const filters = {
    category: payload.category,
    jobRole: payload.jobRole,
    difficulty: payload.difficulty,
    language: payload.language,
  };
  let selected;
  let activity = null;
  if (payload.source === 'notes') {
    const generated = await generateQuestionsFromNote(payload.noteId, { ...filters, count });
    selected = generated.items.map(toQuestionSnapshot);
  } else if (payload.source === 'resume') {
    const generated = await generateQuestionsFromResume(payload.resumeId, { ...filters, count });
    selected = generated.items.map(toQuestionSnapshot);
  } else {
    const allMatching = await listLocalQuestions({ ...filters, page: 1, limit: Number.MAX_SAFE_INTEGER });
    const preferredQuestion = payload.preferredQuestionId
      ? allMatching.items.find((question) => question.id === payload.preferredQuestionId)
      : null;
    if (preferredQuestion) {
      selected = [toQuestionSnapshot(preferredQuestion)];
    } else if (payload.category === 'communication') {
      const recent = await getRecentQuestionTexts();
      const selectedSkills = Array.isArray(payload.skills) ? payload.skills : [];
      const requestsActiveListening = (payload.language || 'en') === 'en'
        && selectedSkills.some((skill) => /^active listening$/iu.test(String(skill).trim()));
      if (requestsActiveListening) {
        const story = ACTIVE_LISTENING_STORIES[Math.floor(Math.random() * ACTIVE_LISTENING_STORIES.length)];
        activity = { type: 'active-listening', story };
      }
      selected = [await createCommunicationQuestion(payload, {
        availableQuestions: allMatching.items,
        askedQuestions: recent,
        activity,
      })];
    } else {
      const selectedSkills = Array.isArray(payload.skills) ? payload.skills : [];
      const candidates = selectedSkills.length
        ? allMatching.items.filter((question) => selectedSkills.includes(question.skill))
        : allMatching.items;
      const chosen = await randomLocalQuestions({
        ...filters,
        count,
        ...(selectedSkills.length ? { skill: selectedSkills[0] } : {}),
      });
      const selectedById = new Map(chosen.items.map((question) => [question.id, question]));
      if (selectedSkills.length) {
        for (const question of candidates) {
          if (selectedById.size >= count) break;
          selectedById.set(question.id, question);
        }
      }
      selected = [...selectedById.values()].slice(0, count).map(toQuestionSnapshot);
    }
  }
  while (selected.length < count) selected.push(createTemplateQuestion(payload, selected.length));

  const now = new Date().toISOString();
  const interview = {
    id: createId(prefix),
    clientId: createId(),
    ...payload,
    ...(activity ? { activity } : {}),
    questionCount: selected.length,
    questions: selected,
    status: 'draft',
    currentIndex: 0,
    elapsedSeconds: 0,
    createdAt: now,
    updatedAt: now,
  };
  await saveInterviewSnapshot({
    interview,
    answers: {},
    currentIndex: 0,
    elapsedSeconds: 0,
    questionElapsedSeconds: 0,
  });
  return interview;
}

export async function saveInterviewSnapshot(snapshot) {
  if (!snapshot?.interview?.id) throw new Error('An interview ID is required to save offline progress.');
  const record = {
    ...snapshot,
    id: snapshot.interview.id,
    savedAt: new Date().toISOString(),
  };
  await putRecord('interviews', record);
  return record;
}

export async function getInterviewSnapshot(interviewId) {
  return (await getRecord('interviews', interviewId)) || null;
}

export async function listInterviewSnapshots() {
  return getAllRecords('interviews');
}

export async function removeInterviewSnapshot(interviewId) {
  await deleteRecord('interviews', interviewId);
}

export async function removeLocalInterviewData(interviewId, reportId) {
  await deleteRecord('interviews', interviewId);
  for (const answer of await listLocalAnswers(interviewId)) await deleteRecord('answers', answer.id);
  for (const report of await listLocalReports()) {
    if (report.id === reportId || report.interviewId === interviewId) await deleteRecord('reports', report.id);
  }
  for (const entry of await getAllRecords('syncQueue')) {
    if (entry.localId === interviewId) await deleteRecord('syncQueue', entry.id);
  }
  await deleteRecord('settings', `interview-map:${interviewId}`);
}

function answerRecordId(interviewId, answer) {
  return `${interviewId}:${answer.questionIndex}`;
}

export async function saveLocalAnswer(interviewId, answer) {
  const record = {
    ...answer,
    id: answer.id || answerRecordId(interviewId, answer),
    interviewId,
    savedAt: new Date().toISOString(),
  };
  await putRecord('answers', record);
  return record;
}

export async function listLocalAnswers(interviewId) {
  return (await getAllRecords('answers')).filter((answer) => answer.interviewId === interviewId);
}

export async function getLocalAnswer(interviewId, answerId) {
  const direct = await getRecord('answers', answerId);
  const answer = direct?.interviewId === interviewId
    ? direct
    : (await listLocalAnswers(interviewId)).find((item) => item.id === answerId);
  if (!answer) {
    const error = new Error('Answer not found.');
    error.status = 404;
    error.code = 'ANSWER_NOT_FOUND';
    throw error;
  }
  return answer;
}

export async function queueAnswerForSync(interviewId, answer) {
  const record = {
    ...answer,
    id: `answers:${answerRecordId(interviewId, answer)}`,
    type: 'answers.submit',
    localId: interviewId,
    payload: { localId: interviewId, answers: [answer] },
    createdAt: new Date().toISOString(),
    attempts: 0,
    status: 'pending',
  };
  await putRecord('syncQueue', record);
  return record;
}

export async function markAnswerSynced(interviewId, answer) {
  const questionIndex = Number(answer.questionIndex);
  for (const entry of await getAllRecords('syncQueue')) {
    if (entry.id === `answers:${answerRecordId(interviewId, answer)}`) {
      await deleteRecord('syncQueue', entry.id);
      continue;
    }
    if (entry.type !== 'answers.submit' || entry.localId !== interviewId || !Array.isArray(entry.payload?.answers)) continue;
    const remaining = entry.payload.answers.filter((queuedAnswer) => Number(queuedAnswer.questionIndex) !== questionIndex);
    if (remaining.length === entry.payload.answers.length) continue;
    if (!remaining.length) await deleteRecord('syncQueue', entry.id);
    else await putRecord('syncQueue', { ...entry, payload: { ...entry.payload, answers: remaining } });
  }
}

export async function listQueuedAnswers() {
  return (await getAllRecords('syncQueue')).filter((item) => item.type === 'answers.submit' || item.interviewId);
}

export async function saveLocalReport(report) {
  if (!report?.id) throw new Error('A report ID is required to save an offline report.');
  await putRecord('reports', report);
  return report;
}

export async function getLocalReport(reportId) {
  return getRecord('reports', reportId);
}

export async function listLocalReports() {
  return getAllRecords('reports');
}

export async function getInterviewIdMapping(localId) {
  const mapping = await getRecord('settings', `interview-map:${localId}`);
  return mapping?.serverId || null;
}

export async function replaceLocalInterview(localId, serverInterview) {
  if (!serverInterview?.id) throw new Error('The server interview ID is required for synchronization.');
  const localSnapshot = await getInterviewSnapshot(localId);
  const serverSnapshot = {
    ...(localSnapshot || {}),
    id: serverInterview.id,
    interview: serverInterview,
    savedAt: new Date().toISOString(),
  };
  if (localSnapshot?.answers) serverSnapshot.answers = localSnapshot.answers;
  await putRecord('interviews', serverSnapshot);
  await putRecord('settings', { key: `interview-map:${localId}`, serverId: serverInterview.id });

  for (const answer of await listLocalAnswers(localId)) {
    await saveLocalAnswer(serverInterview.id, {
      ...answer,
      id: `${serverInterview.id}-answer-${answer.questionIndex}`,
      interviewId: serverInterview.id,
    });
    await deleteRecord('answers', answer.id);
  }
  for (const report of await listLocalReports()) {
    if (report.interviewId === localId) {
      await putRecord('reports', { ...report, interviewId: serverInterview.id, id: serverInterview.reportId || report.id });
      if (report.id !== serverInterview.reportId) await deleteRecord('reports', report.id);
    }
  }
  if (localId !== serverInterview.id) await deleteRecord('interviews', localId);
}
