import { AppError } from './errors.js';
import { cosineSimilarity } from './rag.js';

export const evaluationSchema = {
  type: 'object',
  properties: {
    score: { type: 'number', minimum: 0, maximum: 10 },
    good: { type: 'array', items: { type: 'string' } },
    missing: { type: 'array', items: { type: 'string' } },
    better_answer: { type: 'string' },
    next_question: { type: 'string' },
    covered_topics: { type: 'array', items: { type: 'string' } },
    coverage_complete: { type: 'boolean' }
  },
  required: ['score', 'good', 'missing', 'better_answer', 'next_question', 'covered_topics', 'coverage_complete'],
  additionalProperties: false
};

const questionSchema = {
  type: 'object',
  properties: { question: { type: 'string' } },
  required: ['question'],
  additionalProperties: false
};

function normalizeQuestion(question) {
  return question.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

function containsRoleArtifact(text) {
  return /(?:🧵|🧹)\s*(?:user|assistant)\s*$/iu.test(text)
    || /<\|(?:user|assistant)\|>/iu.test(text);
}

function normalizeFollowUpQuestion(text) {
  const cleanText = text
    .replace(/(?:🧵|🧹)\s*(?:user|assistant)\s*$/iu, '')
    .replace(/<\|(?:user|assistant)\|>/giu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const questionEnd = cleanText.indexOf('?');
  const firstQuestion = questionEnd >= 0
    ? cleanText.slice(0, questionEnd + 1)
    : cleanText.split(/[.!]\s*/u, 1)[0];
  const concise = firstQuestion.split(/\s+/u).slice(0, 25).join(' ');
  return concise ? `${concise.replace(/[?.!]+$/u, '')}?` : '';
}

function isFeedbackStatement(text) {
  return !text.includes('?');
}

function relevantReferenceText(question, sourceText) {
  if (!sourceText) return '';
  const stopWords = new Set([
    'what', 'when', 'where', 'which', 'that', 'this', 'does', 'your', 'would', 'could',
    'should', 'from', 'with', 'about', 'have', 'into', 'their', 'there', 'then', 'than',
    'explain', 'describe', 'discuss', 'give', 'tell', 'happen', 'happens', 'according',
    'difference', 'between', 'react'
  ]);
  const terms = [...new Set(normalizeQuestion(question)
    .split(' ')
    .filter((word) => word.length > 3 && !stopWords.has(word)))];
  const sections = sourceText
    .split(/(?=\[PDF pages? [^\]]+\])/u)
    .map((section) => section.trim())
    .filter(Boolean);
  if (!terms.length || sections.length < 2) return sourceText.slice(0, 4000);

  const ranked = sections.map((section, index) => ({
    section,
    index,
    matches: terms.reduce((count, term) => count + (normalizeQuestion(section).includes(term) ? 1 : 0), 0)
  })).filter((item) => item.matches > 0)
    .sort((left, right) => right.matches - left.matches || left.index - right.index)
    .slice(0, 2)
    .sort((left, right) => left.index - right.index);
  return (ranked.length ? ranked.map((item) => item.section) : sections.slice(0, 1))
    .map((section) => section.slice(0, 2000))
    .join('\n\n');
}

async function repeatsAskedQuestion(ollama, question, askedQuestions, coverageComplete, currentQuestion = null) {
  const normalized = normalizeQuestion(question);
  if (askedQuestions.some((item) => normalizeQuestion(item) === normalized)) return true;
  if (askedQuestions.length === 0 || typeof ollama.embed !== 'function') return false;

  const recentQuestions = askedQuestions;
  const embeddings = await ollama.embed([question, ...recentQuestions]);
  if (
    !Array.isArray(embeddings)
    || embeddings.length !== recentQuestions.length + 1
    || embeddings.some((embedding) => (
      !Array.isArray(embedding)
      || embedding.length === 0
      || !embedding.every(Number.isFinite)
    ))
  ) {
    throw new AppError(502, 'INVALID_QUESTION_EMBEDDING', 'The local embedding model returned invalid question similarity data.');
  }
  const threshold = coverageComplete ? 0.85 : 0.75;
  return recentQuestions.some((askedQuestion, index) => {
    const currentQuestionThreshold = coverageComplete ? 0.95 : 0.88;
    const questionThreshold = askedQuestion === currentQuestion ? currentQuestionThreshold : threshold;
    return cosineSimilarity(embeddings[0], embeddings[index + 1]) >= questionThreshold;
  });
}

async function findFallbackQuestion(
  ollama,
  topic,
  askedQuestions,
  coverageComplete,
  currentQuestion = null,
  sourceText = '',
  language = 'en',
  onFallback
) {
  const topicLabel = topic.trim().replace(/[?.!]+$/u, '');
  const referenceSentences = sourceText
    .replace(/\[PDF pages? [^\]]+\]/gu, '')
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.replace(/\s+/gu, ' ').trim())
    .filter((sentence) => sentence.length >= 30 && sentence.length <= 240);
  const candidates = [
    ...referenceSentences.map((sentence) => (
      `According to the PDF, what does this point mean: "${sentence.replace(/[.!?]+$/u, '')}"?`
    )),
    `What trade-offs would you consider when applying ${topicLabel} in practice?`,
    `What common challenge can arise when working with ${topicLabel}, and how would you address it?`,
    `How would you explain the key purpose of ${topicLabel} to a new team member?`,
    `What is one practical example of using ${topicLabel} in a real project?`
  ];
  for (const candidate of candidates) {
    if (!await repeatsAskedQuestion(ollama, candidate, askedQuestions, coverageComplete, currentQuestion)) {
      if (language === 'en') return candidate;
      const translated = await ollama.chat([
        {
          role: 'system',
          content: 'Translate the interview question into the selected language using its native script. Return exactly one short question, without an introduction. Keep common technical terms in English.'
        },
        { role: 'user', content: candidate }
      ], {
        language,
        options: { temperature: 0, num_predict: 96 },
        onFallback
      });
      const questionText = translated.replace(/\s+/gu, ' ').trim();
      if (!questionText || questionText.length > 240 || containsRoleArtifact(questionText)
        || questionText.split(/\s+/u).length > 25
        || questionText.split(/[.!?।]+/u).filter(Boolean).length > 1) {
        continue;
      }
      const question = `${questionText.replace(/[?.!।]+$/u, '')}?`;
      if (!await repeatsAskedQuestion(ollama, question, askedQuestions, coverageComplete, currentQuestion)) {
        return question;
      }
    }
  }
  return null;
}

export function parseEvaluation(content, { isFinal = false } = {}) {
  const firstBrace = content.indexOf('{');
  const lastBrace = content.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) throw new Error('Response is not a JSON object.');

  let value;
  try {
    value = JSON.parse(content.slice(firstBrace, lastBrace + 1));
  } catch {
    throw new Error('Response contains invalid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Response must be a JSON object.');
  }
  const violations = [];
  if (!Number.isFinite(value.score) || value.score < 0 || value.score > 10) violations.push('score must be a number from 0 to 10');
  if (!Array.isArray(value.good) || value.good.length > 3 || !value.good.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 240 && isFeedbackStatement(item))) violations.push('good must contain at most three concise declarative feedback statements');
  if (!Array.isArray(value.missing) || value.missing.length > 3 || !value.missing.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 240 && isFeedbackStatement(item))) violations.push('missing must contain at most three concise declarative feedback statements');
  if (typeof value.better_answer !== 'string' || !value.better_answer.trim()) violations.push('better_answer must be non-empty text');
  if (typeof value.better_answer === 'string' && value.better_answer.length > 800) violations.push('better_answer must be 800 characters or fewer');
  if (typeof value.next_question !== 'string' || (!isFinal && !value.next_question.trim())) violations.push('next_question must be non-empty text unless this is the final turn');
  const nextQuestion = typeof value.next_question === 'string' && !isFinal
    ? normalizeFollowUpQuestion(value.next_question)
    : '';
  if (!isFinal && !nextQuestion) violations.push('next_question must contain one concise question');
  if (!Array.isArray(value.covered_topics)) violations.push('covered_topics must be an array');
  if (typeof value.coverage_complete !== 'boolean') violations.push('coverage_complete must be boolean');
  if (value.score > 0 && Array.isArray(value.good) && value.good.length === 0) violations.push('good must contain a specific strength when score is above zero');
  if (value.score < 7 && Array.isArray(value.missing) && value.missing.length === 0) violations.push('missing must contain a specific gap when score is below seven');
  if (violations.length) throw new Error(`Invalid feedback: ${violations.join('; ')}.`);
  const coveredTopics = value.covered_topics
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim().slice(0, 160))
    .slice(0, 5);
  return {
    score: value.score,
    good: value.score === 0 ? [] : value.good,
    missing: value.missing,
    better_answer: value.better_answer,
    next_question: nextQuestion,
    covered_topics: coveredTopics,
    coverage_complete: value.coverage_complete
  };
}

export async function evaluateInterviewAnswer(ollama, {
  topic,
  difficulty,
  language = 'en',
  question,
  answer,
  sourceText = '',
  isFinal = false,
  askedQuestions = [],
  coveredTopics = [],
  weakAreas = [],
  round = 1,
  coverageComplete = false,
  onFallback
}) {
  const outputLanguage = { en: 'English', te: 'Telugu', hi: 'Hindi' }[language] || language;
  const referenceText = relevantReferenceText(question, sourceText);
  let latestEvaluation;
  const messages = [
    {
      role: 'system',
      content: `Evaluate only what the candidate actually says in their answer to the current question. Reference excerpts are only for checking correctness; they are not evidence that the candidate mentioned a fact. Do not invent strengths or gaps, and never list a point the answer already states as missing. If the answer does not address the question, score 0. Good and missing must be concise declarative statements about the candidate answer, never questions, copied interview questions, page references, or topic labels. Calibrate scores: 0 empty or wholly irrelevant; 1–3 mostly incorrect; 4–6 partially correct with important omissions; 7–8 clear and accurate with minor gaps; 9–10 complete and strong. Return only JSON matching the schema. Keep good and missing to at most two short items, each under 20 words. Keep better_answer to at most two sentences and 45 words; no markdown, code blocks, or examples. Keep next_question to one concise question under 20 words. Keep covered_topics to at most three concepts actually demonstrated in the answer. Scores below 7 need one specific missing item; scores above 0 need one specific good item; score 0 has no good items. Write every natural-language value in ${outputLanguage}, using its native script. The candidate may use Latin transliteration; understand it, but reply in the selected language. Preserve common technical terms in English when appropriate.`
    },
    {
      role: 'user',
      content: [
        `Topic: ${topic}`,
        `Difficulty: ${difficulty}`,
        `Output language: ${outputLanguage}`,
        `Interview round: ${round}`,
        `Coverage was already complete: ${coverageComplete ? 'yes' : 'no'}`,
        `CURRENT QUESTION:\n${question}`,
        `CANDIDATE ANSWER (judge this text only):\n${answer}`,
        referenceText ? `REFERENCE EXCERPTS (not candidate statements):\n${referenceText}` : '',
        `This is the final question: ${isFinal ? 'yes' : 'no'}.`
      ].filter(Boolean).join('\n\n')
    }
  ];

  const maxAttempts = 3;
  let lastValidationError = '';
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const requestMessages = attempt === maxAttempts - 1
      ? [
        {
          role: 'system',
          content: `Use only the candidate answer to evaluate the current question; reference text is not proof the candidate said something. Return only the required JSON. good/missing must be concise declarative statements about the answer, not questions or copied history. Never invent a strength or gap. Provide better_answer in at most two sentences and 45 words, no markdown. Provide one new next_question under 20 words. Write every natural-language value in ${outputLanguage}, using its native script.`
        },
        {
          role: 'user',
          content: [
            `Topic: ${topic}`,
            `Difficulty: ${difficulty}`,
            `Output language: ${outputLanguage}`,
            `CURRENT QUESTION:\n${question}`,
            `CANDIDATE ANSWER (judge this text only):\n${answer}`,
            referenceText ? `REFERENCE EXCERPTS (not candidate statements):\n${referenceText}` : '',
            `Final retry: previous output failed validation (${lastValidationError}). Return all required fields with actual feedback, not empty placeholders.`,
            `This is the final question: ${isFinal ? 'yes' : 'no'}.`
          ].filter(Boolean).join('\n\n')
        }
      ]
      : messages;
    let content;
    try {
      content = await ollama.chat(requestMessages, {
        format: evaluationSchema,
        options: {
          temperature: attempt === 0 ? 0 : 0.2,
          repeat_penalty: attempt === 0 ? 1.15 : 1.2,
          num_predict: 512
        },
        think: false,
        language,
        onFallback
      });
    } catch (error) {
      const isTokenRepeatError = error instanceof AppError
        && error.code === 'OLLAMA_ERROR'
        && /prediction aborted, token repeat limit reached/iu.test(error.message);
      if (!isTokenRepeatError) throw error;
      lastValidationError = error.message;
      if (attempt === maxAttempts - 1) {
        throw new AppError(502, 'INVALID_EVALUATION', 'The local model repeatedly stopped while generating interview feedback. Try again or use a shorter answer.');
      }
      continue;
    }
    try {
      const evaluation = parseEvaluation(content, { isFinal });
      latestEvaluation = evaluation;
      if (evaluation.next_question && await repeatsAskedQuestion(
        ollama,
        evaluation.next_question,
        askedQuestions,
        coverageComplete,
        askedQuestions.at(-1) || null
      )) {
        throw new Error('The next question repeats a question already asked.');
      }
      return evaluation;
    } catch (error) {
      if (error instanceof AppError) throw error;
      lastValidationError = error.message;
      if (attempt === maxAttempts - 1) {
        if (error.message.includes('repeats a question') && latestEvaluation) {
          const nextQuestion = sourceText
            ? await generateQuestion(ollama, {
              topic,
              difficulty,
              language,
              sourceText,
              askedQuestions,
              coveredTopics: [...coveredTopics, ...latestEvaluation.covered_topics],
              weakAreas: [...weakAreas, ...latestEvaluation.missing],
              round,
              coverageComplete: coverageComplete || latestEvaluation.coverage_complete,
              onFallback
            })
            : await findFallbackQuestion(
              ollama,
              topic,
              askedQuestions,
              coverageComplete,
              askedQuestions.at(-1) || null,
              '',
              language,
              onFallback
            );
          if (nextQuestion) return { ...latestEvaluation, next_question: nextQuestion };
        }
        throw new AppError(502, 'INVALID_EVALUATION', `The local model could not produce valid interview feedback after three attempts: ${error.message}`);
      }
      messages.push(
        { role: 'assistant', content },
        {
          role: 'user',
          content: error.message.includes('repeats a question')
            ? 'Retry. The last next_question repeated an earlier question. Ask about a different reference concept or practical aspect. Return only the required JSON object.'
            : `Retry. The previous response was invalid: ${error.message}. Do not return an empty/default placeholder object. Re-evaluate the candidate's actual answer and populate every required field. If the answer is empty or wholly irrelevant, use score 0, good [], and a specific missing item; otherwise apply the scoring rubric accurately. Provide a concise non-empty better_answer. ${isFinal ? 'This is the final turn, so next_question must be empty.' : 'Provide one non-empty next_question that does not repeat any listed question.'} Return only the required JSON object.`
        }
      );
    }
  }
  throw new AppError(502, 'INVALID_EVALUATION', 'The local model could not produce valid interview feedback.');
}

export function buildReport(interview) {
  const scores = interview.turns.map((turn) => turn.feedback.score);
  const responseTimes = interview.turns
    .map((turn) => turn.responseTimeMs)
    .filter((time) => Number.isFinite(time) && time >= 0);
  const averageScore = scores.length
    ? Math.round((scores.reduce((total, score) => total + score, 0) / scores.length) * 10) / 10
    : 0;
  const weakTopics = [...new Set(interview.turns
    .filter((turn) => turn.feedback.score < 7)
    .flatMap((turn) => turn.feedback.missing)
    .map((item) => item.trim())
    .filter(Boolean))];
  const studyTopics = [...new Set(interview.turns
    .flatMap((turn) => turn.feedback.missing)
    .map((item) => item.trim())
    .filter(Boolean))];

  return {
    interviewId: interview.id,
    topic: interview.topic,
    questionCount: interview.turns.length,
    skippedQuestionCount: (interview.skippedQuestions || []).length,
    averageScore,
    averageResponseTimeMs: responseTimes.length
      ? Math.round(responseTimes.reduce((total, time) => total + time, 0) / responseTimes.length)
      : null,
    weakTopics,
    whatToStudyNext: studyTopics.length
      ? studyTopics.slice(0, 5)
      : ['Keep practicing concise answers with a clear example and measurable outcome.']
  };
}

export async function generateQuestion(ollama, {
  topic,
  difficulty,
  language = 'en',
  sourceText = '',
  askedQuestions = [],
  previousAnswer = '',
  activityType = '',
  coveredTopics = [],
  weakAreas = [],
  round = 1,
  coverageComplete = false,
  onFallback
}) {
  const outputLanguage = { en: 'English', te: 'Telugu', hi: 'Hindi' }[language] || language;
  const recentQuestions = askedQuestions.slice(-12);
  const recentCoveredTopics = coveredTopics.slice(-30);
  const previousWeakAreas = weakAreas.slice(-8);
  const messages = [
    {
      role: 'system',
      content: `${activityType === 'active-listening'
        ? "You are running an active-listening exercise based on a short story in the reference excerpt. Ask exactly one concise question in one sentence and no more than 25 words about a specific story detail that has not already been asked. Use the candidate's previous answer, when present, to choose a useful follow-up about a different detail. Do not repeat the story, reveal the answer, or ask general interview questions. No introductions, numbering, role labels, emoji, or extra questions."
        : 'Create exactly one short interview question in one sentence, no more than 25 words. Match the requested difficulty and topic and use reference excerpts when supplied. When a previous answer is provided, ask a meaningful follow-up that probes an uncovered detail, rationale, or result. Ask about one concept only. No examples, second requests, introductions, numbering, role labels, emoji, or extra questions.'} Write the question in ${outputLanguage}, using its native script. Understand user input in Latin transliteration and preserve common technical terms in English.`
    },
    {
      role: 'user',
      content: [
        `Topic: ${topic}`,
        `Difficulty: ${difficulty}`,
        `Output language: ${outputLanguage}`,
        previousAnswer ? `Candidate's previous answer:\n${previousAnswer.slice(0, 2000)}` : '',
        `Interview round: ${round}`,
        `Coverage complete: ${coverageComplete ? 'yes' : 'no'}`,
        sourceText ? `Reference excerpts:\n${sourceText}` : '',
        recentQuestions.length ? `Asked questions (most recent ${recentQuestions.length}):\n${recentQuestions.map((item) => `- ${item}`).join('\n')}` : '',
        recentCoveredTopics.length ? `Covered topics so far:\n${recentCoveredTopics.map((item) => `- ${item}`).join('\n')}` : '',
        previousWeakAreas.length ? `Weak areas to revisit:\n${previousWeakAreas.map((item) => `- ${item}`).join('\n')}` : '',
        'Return the question in the required JSON object.'
      ].filter(Boolean).join('\n\n')
    }
  ];

  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const content = await ollama.chat(messages, {
      format: questionSchema,
      options: {
        temperature: attempt > 0 ? 0.7 : (recentQuestions.length ? 0.6 : 0.2),
        num_predict: 96
      },
      think: false,
      language,
      onFallback
    });
    try {
      const value = JSON.parse(content);
      const questionText = typeof value.question === 'string' ? value.question.trim() : '';
      const sentenceCount = questionText.split(/[.!?]+/u).filter(Boolean).length;
      if (!questionText || questionText.length > 240 || containsRoleArtifact(questionText)
        || questionText.split(/\s+/u).length > 25
        || sentenceCount > 1
        || (questionText.match(/\?/gu) || []).length > 1) {
        throw new Error('Question must be one short sentence under 240 characters and 25 words.');
      }
      const question = questionText.replace(/\s+/gu, ' ');
      const formattedQuestion = `${question.replace(/[?.!]+$/u, '')}?`;
      if (await repeatsAskedQuestion(ollama, formattedQuestion, askedQuestions, coverageComplete)) {
        throw new Error('The question repeats a question already asked.');
      }
      return formattedQuestion;
    } catch (error) {
      if (error instanceof AppError) throw error;
      lastError = error;
      if (attempt === 0) {
        messages.push(
          { role: 'assistant', content },
          {
            role: 'user',
            content: `Retry once. Your previous question was rejected: ${error.message}. The following recent questions are forbidden: ${recentQuestions.map((item) => `- ${item}`).join('\n')}. Ask about a different concept or practical aspect, not a paraphrase. Return only a JSON object with one question string.`
          }
        );
      }
    }
  }
  if (lastError?.message.includes('repeats a question')) {
    const fallback = await findFallbackQuestion(
      ollama,
      topic,
      askedQuestions,
      coverageComplete,
      null,
      sourceText,
      language,
      onFallback
    );
    if (fallback) return fallback;
  }
  throw new AppError(502, 'INVALID_QUESTION', `The local model could not produce a distinct question: ${lastError?.message || 'Unknown question error'}`);
}
