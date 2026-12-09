const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const Question = require("../models/Question");
const env = require("../config/env");
const ApiError = require("../utils/ApiError");
const { extractTopics, extractDefinitions, extractKeywords } = require("./notesProcessor");

function validGeneratedQuestion(value) {
  return value
    && typeof value.text === "string"
    && value.text.trim().length >= 15
    && value.text.trim().length <= 500
    && typeof value.skill === "string"
    && typeof value.expectedAnswer === "string"
    && value.expectedAnswer.trim().length > 0
    && Array.isArray(value.keywords)
    && value.keywords.some((keyword) => typeof keyword === "string" && keyword.trim());
}

function normalizeQuestionText(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/^q(?:uestion)?\s*:\s*/u, "")
    .replace(/\s+consider this for the .+ role\.?$/u, "")
    .replace(/[.!?]+$/u, "")
    .replace(/\s+/gu, " ");
}

function isPromptEcho(value) {
  return /\b(?:previous question|do not repeat|blocked questions|return only the required json|write a different question|create one original mock interview question)\b/iu.test(value);
}

const generatedQuestionSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    skill: { type: "string" },
    expectedAnswer: { type: "string" },
    keywords: { type: "array", items: { type: "string" } },
  },
  required: ["text", "skill", "expectedAnswer", "keywords"],
  additionalProperties: false,
};

async function generateLocalQuestion(context, excludedTexts = []) {
  const recentTurns = (context.recentTurns || []).slice(-4).map((turn) => ({
    question: String(turn.question || "").slice(0, 350),
    answer: String(turn.answer || "").slice(0, 500),
  }));
  const previouslyAsked = excludedTexts.slice(-20);
  const rejected = [];
  let retryFeedback = "";
  let lastIssue = "";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetch(`${env.ollamaBaseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          model: env.ollamaChatModel,
          stream: false,
          think: false,
          format: generatedQuestionSchema,
          options: { temperature: Math.min(0.9, 0.6 + attempt * 0.15), num_predict: 256 },
          messages: [
            {
              role: "system",
              content: "You are a mock interview coach. Return exactly one fresh, practical interview question with a concise expected answer and 3-6 keywords. Never repeat or discuss the blocked questions. Return only the required JSON object.",
            },
            {
              role: "user",
              content: JSON.stringify({
                role: context.jobRole,
                category: context.category,
                difficulty: context.difficulty,
                language: context.language,
                skills: context.skills || [],
                coveredTopics: context.coveredTopics || [],
                interviewQuestionNumber: context.questionNumber,
                recentTurns,
                blockedQuestions: [...previouslyAsked, ...rejected],
                retryFeedback,
              }),
            },
          ],
        }),
      });
    } catch (error) {
      throw new ApiError(503, `Could not reach local Ollama at ${env.ollamaBaseUrl}: ${error.message}`);
    }

    if (!response.ok) {
      throw new ApiError(503, `Local Ollama returned HTTP ${response.status}. Check that ${env.ollamaChatModel} is installed.`);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new ApiError(502, "Local Ollama returned an unreadable response while generating an interview question.");
    }

    let generated;
    try {
      generated = JSON.parse(data?.message?.content || "");
    } catch {
      lastIssue = "The previous response was not valid JSON. Return the required JSON object only.";
      retryFeedback = lastIssue;
      continue;
    }
    if (!validGeneratedQuestion(generated)) {
      lastIssue = "The previous response omitted a required field. Include text, skill, expectedAnswer, and keywords.";
      retryFeedback = lastIssue;
      continue;
    }

    const text = generated.text.trim().replace(/^q(?:uestion)?\s*:\s*/iu, "");
    const normalized = normalizeQuestionText(text);
    if (isPromptEcho(text)) {
      rejected.push(text);
      lastIssue = "The previous response repeated instructions instead of asking an interview question.";
      retryFeedback = lastIssue;
      continue;
    }

    const duplicates = [...excludedTexts, ...rejected].some((item) => normalizeQuestionText(item) === normalized);
    if (duplicates) {
      rejected.push(text);
      lastIssue = "The previous question repeated a question already asked. Write a different question.";
      retryFeedback = lastIssue;
      continue;
    }

    return {
      id: `ollama-${randomUUID()}`,
      text,
      skill: generated.skill.trim().slice(0, 120) || "Problem Solving",
      expectedAnswer: generated.expectedAnswer.trim().slice(0, 4000),
      keywords: generated.keywords
        .filter((keyword) => typeof keyword === "string" && keyword.trim())
        .slice(0, 12)
        .map((keyword) => keyword.trim().slice(0, 100)),
      timeLimitSeconds: 150,
      difficulty: context.difficulty || "medium",
      category: context.category || "general",
      source: "ollama",
    };
  }

  if (lastIssue) {
    throw new ApiError(503, `Local Ollama could not generate a distinct complete question after three attempts. ${lastIssue}`);
  }
  throw new ApiError(503, "Local Ollama repeated interview questions. Please retry to generate a different question.");
}

function cleanUnique(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = String(item).trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function noteQuestions(noteId, userId) {
  if (!mongoose.models.Note || !noteId) return [];
  const Note = mongoose.models.Note;
  const note = await Note.findOne({ _id: noteId, user: userId });
  if (!note) return [];
  const topics = extractTopics(note.content);
  const definitions = extractDefinitions(note.content);
  const terms = cleanUnique([...topics, ...definitions.map((item) => item.term), ...extractKeywords(note.content)]).slice(0, 8);
  const base = terms.map((term) => ({
    id: `notes-${term}`,
    text: `Explain ${term} in your own words.`,
    expectedAnswer: `Describe ${term}, where it is used, and give a practical example.`,
    keywords: [term],
    tags: [term],
    timeLimitSeconds: 150,
    difficulty: "medium",
    skill: term,
    category: "general",
    source: "notes"
  }));
  for (const definition of definitions.slice(0, 3)) {
    base.unshift({
      id: `notes-definition-${definition.term}`,
      text: `What does "${definition.term}" mean?`,
      expectedAnswer: definition.definition,
      keywords: [definition.term, ...extractKeywords(definition.definition)],
      tags: [definition.term, "definition", "notes"],
      timeLimitSeconds: 150,
      difficulty: "medium",
      skill: definition.term,
      category: "general",
      source: "notes"
    });
  }
  return base;
}

async function resumeQuestions(resumeId, userId) {
  if (!mongoose.models.Resume || !resumeId) return [];
  const Resume = mongoose.models.Resume;
  const resume = await Resume.findOne({ _id: resumeId, user: userId });
  if (!resume) return [];
  const extracted = resume.extracted || {};
  const skills = Array.isArray(extracted.skills) ? extracted.skills : [];
  const projects = Array.isArray(extracted.projects) ? extracted.projects : [];
  const result = [];
  for (const project of projects.slice(0, 3)) {
    const name = typeof project === "string" ? project : project.name;
    if (name) result.push({
      id: `resume-project-${name}`,
      text: `Tell me about your project ${name}.`,
      expectedAnswer: "Explain the goal, your responsibilities, technology choices, challenges, and outcome.",
      keywords: [name, "goal", "responsibility", "result"],
      tags: ["project", "resume"],
      timeLimitSeconds: 180,
      difficulty: "medium",
      skill: "Problem Solving",
      category: "general",
      source: "resume"
    });
  }
  for (const skill of cleanUnique(skills).slice(0, 5)) {
    result.push({
      id: `resume-skill-${skill}`,
      text: `How have you used ${skill} in practice?`,
      expectedAnswer: `Describe a concrete situation where you used ${skill}, the action you took, and the result.`,
      keywords: [skill, "example", "result"],
      tags: ["skill", "resume"],
      timeLimitSeconds: 150,
      difficulty: "medium",
      skill,
      category: "technical",
      source: "resume"
    });
  }
  return result;
}

async function generateQuestions({
  count,
  category,
  difficulty,
  language,
  jobRole,
  skill,
  skills,
  noteId,
  resumeId,
  userId,
  preferredQuestionId,
  excludedQuestionIds = [],
  excludedTexts = [],
  recentTurns = [],
  coveredTopics = [],
  questionNumber = 1
}) {
  const filter = {
    isActive: true,
    ownerId: userId
  };
  if (category) filter.category = category;
  if (difficulty) {
    filter.difficulty = {
      beginner: ["beginner", "easy"],
      intermediate: ["intermediate", "medium"],
      advanced: ["advanced", "hard"],
    }[difficulty] || difficulty;
    if (Array.isArray(filter.difficulty)) filter.difficulty = { $in: filter.difficulty };
  }
  if (language) filter.language = language;
  if (jobRole) filter.jobRole = jobRole;
  if (skill) filter.skill = skill;
  if (Array.isArray(skills) && skills.length) filter.skill = { $in: skills };
  const excludedIds = excludedQuestionIds.filter((id) => mongoose.isValidObjectId(id));
  if (excludedIds.length) filter._id = { $nin: excludedIds };
  const excludedTextSet = new Set(excludedTexts.map(normalizeQuestionText));
  const hasUnusedQuestionText = (items) => items.some((item) => (
    !excludedTextSet.has(normalizeQuestionText(item.text))
  ));

  let preferred = null;
  if (preferredQuestionId) {
    if (!mongoose.isValidObjectId(preferredQuestionId)) throw new ApiError(404, "Question not found");
    preferred = await Question.findOne({
      _id: preferredQuestionId,
      isActive: true,
      ownerId: userId
    });
    if (!preferred) throw new ApiError(404, "Question not found");
  }
  const bankResult = await Question.find(filter).limit(Math.max(count * 3, 200));
  let bank = bankResult;
  if (!hasUnusedQuestionText(bank) && filter.jobRole) {
    delete filter.jobRole;
    bank = await Question.find(filter).limit(Math.max(count * 3, 200));
  }
  if (!hasUnusedQuestionText(bank) && filter.skill) {
    delete filter.skill;
    bank = await Question.find(filter).limit(Math.max(count * 3, 200));
  }
  if (!hasUnusedQuestionText(bank) && difficulty) {
    delete filter.difficulty;
    bank = await Question.find(filter).limit(Math.max(count * 3, 200));
  }
  const normalizeBankItem = (item) => ({
    ...item.toJSON(),
    ...(difficulty ? { difficulty } : {}),
    source: item.source === "seed" ? "bank" : item.source,
  });
  const selected = bank.map(normalizeBankItem);
  const preferredItem = preferred
    ? normalizeBankItem(preferred)
    : null;
  const extra = [];
  if (noteId) extra.push(...await noteQuestions(noteId, userId));
  if (resumeId) extra.push(...await resumeQuestions(resumeId, userId));

  const combined = [];
  const seen = new Set(excludedTextSet);
  for (const item of [...(preferredItem ? [preferredItem] : []), ...extra, ...selected]) {
    const key = normalizeQuestionText(item.text);
    if (!seen.has(key) && combined.length < count) {
      seen.add(key);
      combined.push(item);
    }
  }

  while (combined.length < count) {
    const question = await generateLocalQuestion({
      jobRole,
      category,
      difficulty,
      language,
      skills: Array.isArray(skills) ? skills : skill ? [skill] : [],
      coveredTopics: [...coveredTopics, ...combined.map((item) => item.skill).filter(Boolean)],
      recentTurns,
      questionNumber,
    }, [...excludedTextSet, ...combined.map((item) => item.text)]);
    combined.push(question);
  }

  const sources = combined.reduce((totals, item) => {
    totals[item.source || "template"] = (totals[item.source || "template"] || 0) + 1;
    return totals;
  }, {});

  return { questions: combined, sources };
}

module.exports = { generateQuestions, generateLocalQuestion };
