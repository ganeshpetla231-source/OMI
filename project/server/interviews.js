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

async function repeatsAskedQuestion(ollama, question, askedQuestions, coverageComplete, currentQuestion = null) {
  const normalized = normalizeQuestion(question);
  if (askedQuestions.some((item) => normalizeQuestion(item) === normalized)) return true;
  if (askedQuestions.length === 0 || typeof ollama.embed !== 'function') return false;

  const recentQuestions = askedQuestions.slice(-12);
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

async function findFallbackQuestion(ollama, topic, askedQuestions, coverageComplete, currentQuestion = null) {
  const topicLabel = topic.trim().replace(/[?.!]+$/u, '');
  const candidates = [
    `What trade-offs would you consider when applying ${topicLabel} in practice?`,
    `What common challenge can arise when working with ${topicLabel}, and how would you address it?`,
    `How would you explain the key purpose of ${topicLabel} to a new team member?`,
    `What is one practical example of using ${topicLabel} in a real project?`
  ];
  for (const candidate of candidates) {
    if (!await repeatsAskedQuestion(ollama, candidate, askedQuestions, coverageComplete, currentQuestion)) {
      return candidate;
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
  if (
    !Number.isFinite(value.score) || value.score < 0 || value.score > 10
    || !Array.isArray(value.good) || !value.good.every((item) => typeof item === 'string')
    || !Array.isArray(value.missing) || !value.missing.every((item) => typeof item === 'string')
    || typeof value.better_answer !== 'string'
    || !value.better_answer.trim()
    || typeof value.next_question !== 'string'
    || !Array.isArray(value.covered_topics)
    || value.covered_topics.length > 5
    || !value.covered_topics.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 160)
    || typeof value.coverage_complete !== 'boolean'
    || value.better_answer.length > 5000
    || (value.score === 0 && value.good.length > 0)
    || (value.score > 0 && value.good.length === 0)
    || (value.score < 7 && value.missing.length === 0)
    || (!isFinal && !value.next_question.trim())
  ) {
    throw new Error('JSON fields do not match the interview feedback format.');
  }
  return {
    score: value.score,
    good: value.good,
    missing: value.missing,
    better_answer: value.better_answer,
    next_question: isFinal ? '' : value.next_question,
    covered_topics: value.covered_topics,
    coverage_complete: value.coverage_complete
  };
}

export async function evaluateInterviewAnswer(ollama, {
  topic,
  difficulty,
  question,
  answer,
  sourceText = '',
  isFinal = false,
  askedQuestions = [],
  coveredTopics = [],
  weakAreas = [],
  round = 1,
  coverageComplete = false
}) {
  const recentQuestions = askedQuestions.slice(-12);
  const recentCoveredTopics = coveredTopics.slice(-30);
  const previousWeakAreas = weakAreas.slice(-8);
  let latestEvaluation;
  const messages = [
    {
      role: 'system',
      content: 'Evaluate the candidate’s actual answer fairly; do not return placeholder fields. Use supplied reference excerpts for factual expectations when present. Calibrate scores: 0 means empty or wholly irrelevant; 1–3 means mostly incorrect or incomplete; 4–6 means partially correct with important omissions; 7–8 means clear and accurate with minor gaps; 9–10 means complete and strong. Do not score a relevant answer as zero. Return only JSON matching the schema: score 0–10; good and missing as specific, useful short strings; a non-empty better_answer with a concise improved answer; next_question as exactly one relevant interview question; covered_topics as up to five concise concepts demonstrated by this answer; coverage_complete as whether all major topics in the supplied reference have been covered so far. Scores below 7 must include at least one specific missing item. Any score above 0 must include at least one specific good item, and score 0 must not include a good item. Never repeat or merely rephrase any listed asked question. If uncovered concepts remain, ask about one; once coverage is complete, ask a deeper practical follow-up focused on weak areas. When coverage was already complete, keep asking deeper follow-ups.'
    },
    {
      role: 'user',
      content: [
        `Topic: ${topic}`,
        `Difficulty: ${difficulty}`,
        `Interview round: ${round}`,
        `Coverage was already complete: ${coverageComplete ? 'yes' : 'no'}`,
        `Question: ${question}`,
        `Candidate answer: ${answer}`,
        sourceText ? `Reference excerpts:\n${sourceText}` : '',
        recentQuestions.length ? `Asked questions (most recent ${recentQuestions.length}):\n${recentQuestions.map((item) => `- ${item}`).join('\n')}` : '',
        recentCoveredTopics.length ? `Covered topics so far:\n${recentCoveredTopics.map((item) => `- ${item}`).join('\n')}` : '',
        previousWeakAreas.length ? `Weak areas to revisit:\n${previousWeakAreas.map((item) => `- ${item}`).join('\n')}` : '',
        `This is the final question: ${isFinal ? 'yes' : 'no'}.`
      ].filter(Boolean).join('\n\n')
    }
  ];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const content = await ollama.chat(messages, {
      format: evaluationSchema,
      options: { temperature: attempt === 0 ? 0 : 0.6 },
      think: false
    });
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
      if (attempt === 1) {
        if (error.message.includes('repeats a question') && latestEvaluation && !sourceText) {
          const fallback = await findFallbackQuestion(
            ollama,
            topic,
            askedQuestions,
            coverageComplete,
            askedQuestions.at(-1) || null
          );
          if (fallback) return { ...latestEvaluation, next_question: fallback };
        }
        throw new AppError(502, 'INVALID_EVALUATION', 'The local model returned invalid interview feedback twice. Please retry your answer.');
      }
      messages.push(
        { role: 'assistant', content },
        {
          role: 'user',
          content: error.message.includes('repeats a question')
            ? `Retry once. The last next_question repeated a question. These recent questions are forbidden; ask about a different concept or practical aspect: ${recentQuestions.map((item) => `- ${item}`).join('\n')}. Return only the required JSON object.`
            : `Retry once. Correct this validation problem: ${error.message}. Return only the required JSON object.`
        }
      );
    }
  }
  throw new AppError(502, 'INVALID_EVALUATION', 'The local model could not produce valid interview feedback.');
}

export function buildReport(interview) {
  const scores = interview.turns.map((turn) => turn.feedback.score);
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
    weakTopics,
    whatToStudyNext: studyTopics.length
      ? studyTopics.slice(0, 5)
      : ['Keep practicing concise answers with a clear example and measurable outcome.']
  };
}

export async function generateQuestion(ollama, {
  topic,
  difficulty,
  sourceText = '',
  askedQuestions = [],
  coveredTopics = [],
  weakAreas = [],
  round = 1,
  coverageComplete = false
}) {
  const recentQuestions = askedQuestions.slice(-12);
  const recentCoveredTopics = coveredTopics.slice(-30);
  const previousWeakAreas = weakAreas.slice(-8);
  const messages = [
    {
      role: 'system',
      content: 'Create exactly one interview question. Match the requested difficulty and topic. When reference excerpts are supplied, base the question on them. Treat every listed question as forbidden: do not repeat its wording, meaning, or purpose. Choose a materially different concept or practical aspect, such as application, troubleshooting, trade-offs, evaluation, or edge cases when relevant. If coverage is incomplete, choose an uncovered concept; after coverage is complete, ask a deeper practical follow-up focused on weak areas. Do not include an answer, introduction, numbering, or extra questions.'
    },
    {
      role: 'user',
      content: [
        `Topic: ${topic}`,
        `Difficulty: ${difficulty}`,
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
      options: { temperature: attempt > 0 ? 0.7 : (recentQuestions.length ? 0.6 : 0.2) },
      think: false
    });
    try {
      const value = JSON.parse(content);
      if (typeof value.question !== 'string' || !value.question.trim() || value.question.length > 600) {
        throw new Error('Question must be a non-empty string under 600 characters.');
      }
      const question = value.question.trim().replace(/\s+/gu, ' ');
      const formattedQuestion = question.endsWith('?') ? question : `${question}?`;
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
  if (lastError?.message.includes('repeats a question') && !sourceText) {
    const fallback = await findFallbackQuestion(ollama, topic, askedQuestions, coverageComplete);
    if (fallback) return fallback;
  }
  throw new AppError(502, 'INVALID_QUESTION', `The local model could not produce a distinct question: ${lastError?.message || 'Unknown question error'}`);
}
