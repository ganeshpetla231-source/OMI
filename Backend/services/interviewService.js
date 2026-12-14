const mongoose = require("mongoose");
const Interview = require("../models/Interview");
const Answer = require("../models/Answer");
const { generateQuestions } = require("./questionGenerator");
const ApiError = require("../utils/ApiError");
const { recordDeletions } = require("./syncTombstones");

function freezeQuestions(items, style, userId) {
  return items.map((item) => ({
    ownerId: userId,
    questionId: String(item.id || item._id || item.questionId || ""),
    text: item.text,
    expectedAnswer: item.expectedAnswer || "",
    keywords: item.keywords || [],
    timeLimitSeconds: style === "rapid-fire"
      ? Math.max(15, Math.floor((item.timeLimitSeconds || 150) * 0.5))
      : item.timeLimitSeconds || 150,
    skill: item.skill || "Problem Solving",
    difficulty: item.difficulty || "medium",
    source: item.source || "bank"
  })).filter((item) => item.text);
}

async function createInterview(userId, setup) {
  if (setup.clientId) {
    const existing = await Interview.findOne({ user: userId, clientId: setup.clientId });
    if (existing) return { interview: existing, idempotent: true };
  }

  const offlineQuestions = Array.isArray(setup.questions)
    ? setup.questions.filter((item) => item && typeof item.text === "string" && item.text.trim())
    : [];
  const generated = offlineQuestions.length ? { questions: offlineQuestions.map((item, index) => ({
    ...item,
    questionId: String(item.questionId || item.id || `offline-${index + 1}`),
    keywords: Array.isArray(item.keywords) ? item.keywords.filter((keyword) => typeof keyword === "string") : [],
    timeLimitSeconds: Number.isFinite(Number(item.timeLimitSeconds)) && Number(item.timeLimitSeconds) > 0
      ? Number(item.timeLimitSeconds)
      : undefined,
  })) } : await generateQuestions({
    count: 1,
    category: setup.category,
    difficulty: setup.difficulty,
    language: setup.language,
    jobRole: setup.jobRole,
    skill: setup.skill,
    skills: setup.skills,
    noteId: setup.noteId,
    resumeId: setup.resumeId,
    preferredQuestionId: setup.preferredQuestionId,
    userId
  });

  const questions = freezeQuestions(generated.questions, setup.style, userId);
  if (!questions.length) {
    throw new ApiError(400, "No interview questions are available");
  }

  const interview = await Interview.create({
    user: userId,
    clientId: setup.clientId,
    duration: setup.duration,
    questionCount: questions.length,
    category: setup.category,
    difficulty: setup.difficulty,
    language: setup.language,
    jobRole: setup.jobRole,
    skill: setup.skill,
    skills: setup.skills || [],
    mode: setup.mode,
    style: setup.style,
    noteId: setup.noteId,
    resumeId: setup.resumeId,
    questions,
    status: "draft"
  });

  return {
    interview,
    idempotent: false
  };
}

async function generateNextQuestion(userId, id, afterQuestionIndex) {
  const interview = await findOwnedInterview(userId, id);
  if (!["in_progress", "paused"].includes(interview.status)) {
    throw new ApiError(400, "A new question can only be generated for an active interview");
  }
  if (afterQuestionIndex >= interview.questions.length) {
    throw new ApiError(409, "The current question has not been generated");
  }
  if (afterQuestionIndex < interview.questions.length - 1) {
    return interview;
  }

  const recentSnapshots = interview.questions.slice(-4);
  const recentAnswers = await Answer.find({
    interview: interview._id,
    user: userId,
    questionId: { $in: recentSnapshots.map((question) => question.questionId) }
  }).select("questionId answerText status").lean();
  const answersByQuestion = new Map(recentAnswers.map((answer) => [answer.questionId, answer]));
  const context = {
    category: interview.category,
    difficulty: interview.difficulty,
    language: interview.language,
    jobRole: interview.jobRole,
    skills: interview.skills,
    questionNumber: interview.questions.length + 1,
    coveredTopics: [...new Set(interview.questions.slice(-8).map((question) => question.skill).filter(Boolean))],
    recentTurns: recentSnapshots.map((question) => ({
      question: question.text,
      answer: answersByQuestion.get(question.questionId)?.status === "answered"
        ? answersByQuestion.get(question.questionId).answerText
        : ""
    }))
  };
  const generated = await generateQuestions({
    count: 1,
    category: interview.category,
    difficulty: interview.difficulty,
    language: interview.language,
    jobRole: interview.jobRole,
    skills: interview.skills,
    noteId: interview.noteId,
    resumeId: interview.resumeId,
    userId,
    excludedQuestionIds: interview.questions.map((question) => question.questionId),
    excludedTexts: interview.questions.map((question) => question.text),
    recentTurns: context.recentTurns,
    coveredTopics: context.coveredTopics,
    questionNumber: interview.questions.length + 1,
  });
  const question = freezeQuestions(generated.questions, interview.style, userId)[0];
  if (!question) throw new ApiError(500, "Could not generate the next interview question");

  const updated = await Interview.findOneAndUpdate(
    {
      _id: interview._id,
      user: userId,
      status: { $in: ["in_progress", "paused"] },
      questions: { $size: afterQuestionIndex + 1 }
    },
    {
      $push: { questions: question },
      $set: { currentIndex: afterQuestionIndex + 1 },
      $inc: { questionCount: 1 }
    },
    { new: true, runValidators: true }
  );
  if (updated) return updated;

  const latest = await findOwnedInterview(userId, id);
  if (latest.questions.length > afterQuestionIndex + 1) return latest;
  throw new ApiError(409, "Interview changed while generating the next question. Please retry.");
}

async function findOwnedInterview(userId, id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, "Interview not found");
  const interview = await Interview.findOne({ _id: id, user: userId });
  if (!interview) throw new ApiError(404, "Interview not found");
  return interview;
}

async function listInterviews(userId, query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10));
  const filter = { user: userId };
  if (query.status) filter.status = query.status;
  if (query.category) filter.category = query.category;
  if (query.language) filter.language = query.language;
  const [items, total] = await Promise.all([
    Interview.find(filter)
      .select("-questions")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Interview.countDocuments(filter)
  ]);
  return {
    items: items.map((item) => item.toJSON()),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      hasNext: page * limit < total,
      hasPrev: page > 1
    }
  };
}

async function autosaveInterview(userId, id, updates) {
  const interview = await findOwnedInterview(userId, id);
  if (interview.status === "completed") {
    throw new ApiError(400, "Cannot autosave a completed interview");
  }

  const allowed = ["currentIndex", "elapsedSeconds"];
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      interview[key] = updates[key];
    }
  }
  await interview.save();
  return interview;
}

async function deleteInterview(userId, id) {
  const interview = await findOwnedInterview(userId, id);
  for (const name of ["Answer", "Report", "Evaluation"]) {
    const model = mongoose.models[name];
    if (!model) continue;
    const related = await model.find({
      user: userId,
      $or: [{ interview: interview._id }, { interviewId: interview._id }]
    }).select("_id");
    await recordDeletions(userId, name, related);
  }
  await recordDeletions(userId, "Interview", [interview._id]);
  for (const name of ["Answer", "Report", "Evaluation"]) {
    if (!mongoose.models[name]) continue;
    await mongoose.models[name].deleteMany({
      user: userId,
      $or: [{ interview: interview._id }, { interviewId: interview._id }]
    });
  }

  await interview.deleteOne();
  return null;
}

async function startInterview(userId, id) {
  const interview = await findOwnedInterview(userId, id);
  if (interview.status === "completed") {
    throw new ApiError(400, "Cannot start a completed interview");
  }
  if (interview.status === "in_progress") {
    throw new ApiError(400, "Interview is already in progress");
  }
  if (interview.status === "draft" || interview.status === "paused") {
    interview.status = "in_progress";
    interview.pausedAt = null;
    if (!interview.startedAt) interview.startedAt = new Date();
  }
  await interview.save();
  return interview;
}

async function pauseInterview(userId, id, elapsedSeconds) {
  const interview = await findOwnedInterview(userId, id);
  if (interview.status === "completed") {
    throw new ApiError(400, "Cannot pause a completed interview");
  }
  if (interview.status !== "in_progress") {
    throw new ApiError(400, "Only an in-progress interview can be paused");
  }
  interview.status = "paused";
  interview.pausedAt = new Date();
  if (typeof elapsedSeconds === "number") interview.elapsedSeconds = elapsedSeconds;
  await interview.save();
  return interview;
}

async function resumeInterview(userId, id) {
  return startInterview(userId, id);
}

async function completeInterview(userId, id, clientEvaluation) {
  let interview = await findOwnedInterview(userId, id);
  if (interview.status === "completed") {
    if (clientEvaluation !== undefined) {
      interview.clientEvaluation = clientEvaluation;
      await interview.save();
    }
    return interview;
  }
  if (interview.status === "draft") {
    throw new ApiError(400, "Cannot complete an interview before it starts");
  }

  interview.status = "completed";
  interview.completedAt = new Date();
  interview.pausedAt = null;
  interview.totalScore = 0;
  if (clientEvaluation !== undefined) interview.clientEvaluation = clientEvaluation;

  if (mongoose.models.Answer) {
    const Answer = mongoose.models.Answer;
    for (let index = 0; index < interview.questions.length; index += 1) {
      const snapshot = interview.questions[index];
      await Answer.updateOne(
        { interview: interview._id, user: userId, questionId: snapshot.questionId },
        {
          $setOnInsert: {
            interview: interview._id,
            user: userId,
            questionId: snapshot.questionId,
            questionIndex: index,
            answerText: "",
            status: "skipped",
            source: "text",
            attempt: 1
          }
        },
        { upsert: true }
      );
    }
  }

  await interview.save();
  if (mongoose.models.Answer) {
    const answerService = require("./answerService");
    await answerService.reEvaluateAnswers(userId, interview.id);
  }
  interview = await findOwnedInterview(userId, id);
  return interview;
}

module.exports = {
  createInterview,
  generateNextQuestion,
  findOwnedInterview,
  listInterviews,
  autosaveInterview,
  deleteInterview,
  startInterview,
  pauseInterview,
  resumeInterview,
  completeInterview
};
