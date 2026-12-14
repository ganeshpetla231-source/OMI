const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const app = require("../app");
const User = require("../models/User");
const Question = require("../models/Question");
const Interview = require("../models/Interview");
const mockOllamaFetch = require("./mockOllamaFetch");
const { generateLocalQuestion } = require("../services/questionGenerator");

let mongo;
let activeUserId;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  mockOllamaFetch();
  activeUserId = null;
});

async function register(name) {
  const email = `${name.toLowerCase().replace(/\s/g, "")}@example.com`;
  const response = await request(app).post("/api/auth/register").send({
    name,
    email,
    password: "Password1"
  });
  activeUserId = response.body.data.user.id;
  return { token: response.body.data.token, user: response.body.data.user };
}

async function createBankQuestion(overrides = {}) {
  return Question.create({
    ownerId: activeUserId,
    text: "Explain how REST authentication should protect an API.",
    category: "technical",
    jobRole: "Software Engineer",
    skill: "Node.js",
    difficulty: "medium",
    language: "en",
    expectedAnswer: "Use secure tokens, validation, TLS, and authorization checks.",
    keywords: ["token", "TLS", "authorization", "validation"],
    tags: ["rest", "security"],
    evaluationCriteria: ["Security", "Structure"],
    timeLimitSeconds: 180,
    source: "seed",
    isActive: true,
    seedKey: "phase4-auth",
    ...overrides
  });
}

async function createInterview(token, overrides = {}) {
  return request(app)
    .post("/api/interviews")
    .set("Authorization", `Bearer ${token}`)
    .send({
      duration: 10,
      questionCount: 5,
      category: "technical",
      difficulty: "medium",
      language: "en",
      mode: "practice",
      style: "standard",
      clientId: "offline-client-1",
      ...overrides
    });
}

describe("Phase 4 interview lifecycle", () => {
  test("accepts the shared contract difficulty and mode values", async () => {
    const { token } = await register("Contract Interview");
    await createBankQuestion();

    const response = await createInterview(token, {
      difficulty: "beginner",
      mode: "text",
      clientId: "contract-client-1",
    });

    expect(response.status).toBe(201);
    expect(response.body.data.difficulty).toBe("beginner");
    expect(response.body.data.mode).toBe("text");
  });

  test("create validates setup and idempotently returns clientId record", async () => {
    const { token } = await register("Interview One");
    await createBankQuestion();

    const invalid = await request(app)
      .post("/api/interviews")
      .set("Authorization", `Bearer ${token}`)
      .send({ duration: 3, questionCount: 0, category: "unknown" });
    expect(invalid.status).toBe(400);

    const first = await createInterview(token);
    expect(first.status).toBe(201);
    expect(first.body.data.status).toBe("draft");

    const second = await createInterview(token);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
  });

  test("creates an interview with the questions supplied by offline synchronization", async () => {
    const { token } = await register("Offline Interview Questions");
    const suppliedQuestions = [{
      questionId: "local-question-1",
      text: "Describe how you would organize a busy workday.",
      expectedAnswer: "Prioritize tasks and communicate changes.",
      keywords: ["prioritize", "communicate"],
      timeLimitSeconds: 120,
      skill: "Organization",
      difficulty: "beginner",
      source: "bank",
    }];

    const response = await createInterview(token, {
      clientId: "offline-questions-client",
      questions: suppliedQuestions,
    });

    expect(response.status).toBe(201);
    expect(response.body.data.questions).toHaveLength(1);
    expect(response.body.data.questions[0]).toMatchObject({
      questionId: "local-question-1",
      text: suppliedQuestions[0].text,
      expectedAnswer: suppliedQuestions[0].expectedAnswer,
      keywords: suppliedQuestions[0].keywords,
      skill: suppliedQuestions[0].skill,
      source: "bank",
    });
  });

  test("creates one question for every interview and accepts legacy count fields", async () => {
    const { token } = await register("One Question Communication");
    await createBankQuestion({
      text: "Explain how you make a complex topic clear to another person.",
      category: "communication",
      jobRole: "Any role",
      difficulty: "beginner",
      skill: "Communication",
      tags: ["practice:clarity"],
      seedKey: "communication-clarity"
    });
    const preferred = await createBankQuestion({
      text: "Describe a challenging conversation you handled with empathy.",
      category: "communication",
      jobRole: "Any role",
      difficulty: "beginner",
      skill: "Communication",
      tags: ["practice:star"],
      seedKey: "communication-star"
    });
    const setup = {
      duration: 5,
      questionCount: 1,
      category: "communication",
      difficulty: "beginner",
      jobRole: "Any role",
      language: "en",
      clientId: "communication-preferred",
    };

    const selected = await createInterview(token, {
      ...setup,
      preferredQuestionId: preferred.id,
    });
    expect(selected.status).toBe(201);
    expect(selected.body.data.questionCount).toBe(1);
    expect(selected.body.data.questions).toHaveLength(1);
    expect(selected.body.data.questions[0].questionId).toBe(preferred.id);

    const withoutPreference = await createInterview(token, {
      ...setup,
      clientId: "communication-no-preference",
    });
    expect(withoutPreference.status).toBe(201);
    expect(withoutPreference.body.data.questions).toHaveLength(1);

    for (const questionCount of [1, 5, 10, 15, 50]) {
      const legacy = await createInterview(token, {
        questionCount,
        clientId: `legacy-count-${questionCount}`,
      });
      expect(legacy.status).toBe(201);
      expect(legacy.body.data.questionCount).toBe(1);
      expect(legacy.body.data.questions).toHaveLength(1);
    }

    const invalidPreferredId = await createInterview(token, {
      ...setup,
      clientId: "communication-invalid-preference",
      preferredQuestionId: "not-a-mongodb-id",
    });
    expect(invalidPreferredId.status).toBe(400);
  });

  test("selects unseen bank questions when the selected role has no exact bank match", async () => {
    const { token } = await register("Bank Question Progression");
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      text: "Explain how you would validate an API request.",
      seedKey: "relaxed-role-validation",
    });
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      text: "Describe how you would investigate a failing service.",
      seedKey: "relaxed-role-investigation",
    });
    const created = await createInterview(token, {
      jobRole: "Role without an exact bank match",
      difficulty: "beginner",
      clientId: "bank-progression",
    });
    await request(app)
      .post(`/api/interviews/${created.body.data.id}/start`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const next = await request(app)
      .post(`/api/interviews/${created.body.data.id}/next-question`)
      .set("Authorization", `Bearer ${token}`)
      .send({ afterQuestionIndex: 0 })
      .expect(200);

    expect(next.body.data.questions).toHaveLength(2);
    expect(next.body.data.questions[0].text).not.toBe(next.body.data.questions[1].text);
    expect(next.body.data.questions[1].source).toBe("bank");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("bypasses duplicate bank wording to find another unseen question", async () => {
    const { token } = await register("Duplicate Bank Wording");
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      text: "Describe how you would investigate a failing service.",
      seedKey: "duplicate-bank-wording-one",
    });
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      text: "Describe how you would investigate a failing service.",
      seedKey: "duplicate-bank-wording-two",
    });
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      jobRole: "Another role",
      text: "Explain how you would validate an API request.",
      seedKey: "alternate-bank-wording",
    });
    const created = await createInterview(token, {
      jobRole: "Software Engineer",
      difficulty: "beginner",
      clientId: "duplicate-bank-wording",
    });

    await request(app)
      .post(`/api/interviews/${created.body.data.id}/start`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const next = await request(app)
      .post(`/api/interviews/${created.body.data.id}/next-question`)
      .set("Authorization", `Bearer ${token}`)
      .send({ afterQuestionIndex: 0 })
      .expect(200);

    expect(next.body.data.questions).toHaveLength(2);
    expect(next.body.data.questions[0].text).not.toBe(next.body.data.questions[1].text);
    expect(next.body.data.questions[1].source).toBe("bank");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("does not treat role-labeled copies of one bank prompt as distinct questions", async () => {
    const { token } = await register("Role Labeled Bank Copies");
    const prompt = "Explain how you would validate an API request.";
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      text: `${prompt} Consider this for the Software Engineer role.`,
      seedKey: "same-prompt-software-role",
    });
    await createBankQuestion({
      category: "technical",
      difficulty: "easy",
      jobRole: "Data Analyst",
      text: `${prompt} Consider this for the Data Analyst role.`,
      seedKey: "same-prompt-analyst-role",
    });
    const created = await createInterview(token, {
      difficulty: "beginner",
      jobRole: "Software Engineer",
      clientId: "role-labeled-bank-copies",
    });

    await request(app)
      .post(`/api/interviews/${created.body.data.id}/start`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const next = await request(app)
      .post(`/api/interviews/${created.body.data.id}/next-question`)
      .set("Authorization", `Bearer ${token}`)
      .send({ afterQuestionIndex: 0 })
      .expect(200);

    expect(next.body.data.questions).toHaveLength(2);
    expect(next.body.data.questions[1].source).toBe("ollama");
    expect(global.fetch).toHaveBeenCalled();
  });

  test("retries instruction echoes and strips a question label from valid Ollama output", async () => {
    const outputs = [
      {
        text: "Create one original mock interview question.",
        skill: "Problem Solving",
        expectedAnswer: "Explain the approach and give an example.",
        keywords: ["approach", "example"],
      },
      {
        text: "Q: How would you identify and prevent a race condition in a concurrent service?",
        skill: "Concurrency",
        expectedAnswer: "Explain how concurrent operations can conflict and how synchronization or atomic operations prevent it.",
        keywords: ["race condition", "synchronization"],
      },
    ];
    const fetch = jest.spyOn(global, "fetch").mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ message: { content: JSON.stringify(outputs.shift()) } }),
    }));

    const generated = await generateLocalQuestion({
      jobRole: "Software Engineer",
      category: "technical",
      difficulty: "intermediate",
      language: "en",
      questionNumber: 8,
    });

    expect(generated.text).toBe("How would you identify and prevent a race condition in a concurrent service?");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages[1].content).toContain("retryFeedback");
  });

  test("searches beyond the first three bank candidates before using Ollama", async () => {
    const { token } = await register("Question Candidate Window");
    for (let index = 0; index < 5; index += 1) {
      await createBankQuestion({
        category: "technical",
        difficulty: "easy",
        text: `Describe a distinct engineering challenge, scenario ${index + 1}.`,
        seedKey: `candidate-window-${index + 1}`,
      });
    }
    const created = await createInterview(token, {
      difficulty: "beginner",
      jobRole: "Software Engineer",
      clientId: "question-candidate-window",
    });
    const interviewId = created.body.data.id;

    await request(app)
      .post(`/api/interviews/${interviewId}/start`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    let interview = created.body.data;
    for (let questionIndex = 0; questionIndex < 4; questionIndex += 1) {
      const next = await request(app)
        .post(`/api/interviews/${interviewId}/next-question`)
        .set("Authorization", `Bearer ${token}`)
        .send({ afterQuestionIndex: questionIndex })
        .expect(200);
      interview = next.body.data;
      expect(interview.questions[questionIndex + 1].source).toBe("bank");
    }

    expect(new Set(interview.questions.map((question) => question.text)).size).toBe(5);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("generates and evaluates 30 questions one at a time without a timer or count cap", async () => {
    const { token } = await register("Unlimited Interview");
    await createBankQuestion();
    let generatedNumber = 0;
    jest.spyOn(global, "fetch").mockImplementation(async (_url, options) => {
      generatedNumber += 1;
      const requestBody = JSON.parse(options.body);
      expect(requestBody.model).toBe("qwen3:4b");
      expect(requestBody.think).toBe(false);
      expect(typeof requestBody.format).toBe("object");
      expect(requestBody.format.required).toEqual(["text", "skill", "expectedAnswer", "keywords"]);
      expect(requestBody.options.num_predict).toBe(256);
      if (generatedNumber > 1) {
        expect(requestBody.messages[1].content).toContain(
          `Locally generated follow-up question ${generatedNumber - 1}?`
        );
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          message: {
            content: JSON.stringify({
              text: `Locally generated follow-up question ${generatedNumber}?`,
              skill: "Problem Solving",
              expectedAnswer: "Explain the approach, actions, and result.",
              keywords: ["approach", "actions", "result"],
            }),
          },
        }),
      };
    });
    const created = await createInterview(token, {
      questionCount: 500,
      clientId: "unlimited-interview",
    });
    const interviewId = created.body.data.id;
    expect(created.body.data.questions).toHaveLength(1);

    await request(app)
      .post(`/api/interviews/${interviewId}/start`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    let interview = created.body.data;
    const questionTexts = new Set();
    for (let questionIndex = 0; questionIndex < 30; questionIndex += 1) {
      const question = interview.questions[questionIndex];
      questionTexts.add(question.text);
      const answer = await request(app)
        .post(`/api/interviews/${interviewId}/answers`)
        .set("Authorization", `Bearer ${token}`)
        .send({
          questionId: question.questionId,
          questionIndex,
          answerText: "I reviewed the situation, took action, and measured the result.",
          status: "answered",
          timeTakenSeconds: 100000,
        });
      expect(answer.status).toBe(201);

      if (questionIndex < 29) {
        const generated = await request(app)
          .post(`/api/interviews/${interviewId}/next-question`)
          .set("Authorization", `Bearer ${token}`)
          .send({ afterQuestionIndex: questionIndex });
        expect(generated.status).toBe(200);
        interview = generated.body.data;
        expect(interview.questions).toHaveLength(questionIndex + 2);
      }
    }

    expect(questionTexts.size).toBe(30);
    const completed = await request(app)
      .post(`/api/interviews/${interviewId}/complete`)
      .set("Authorization", `Bearer ${token}`);
    expect(completed.status).toBe(200);
    expect(completed.body.data.questions).toHaveLength(30);
    expect(completed.body.data.totalScore).toBeGreaterThan(0);
    expect(generatedNumber).toBe(29);
  }, 60000);

  test("list and get are owner-only", async () => {
    const owner = await register("Owner User");
    await createBankQuestion();
    const other = await register("Other User");
    const created = await createInterview(owner.token);

    const list = await request(app)
      .get("/api/interviews")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    const forbidden = await request(app)
      .get(`/api/interviews/${created.body.data.id}`)
      .set("Authorization", `Bearer ${other.token}`);
    expect(forbidden.status).toBe(404);
  });

  test("happy state flow, autosave, pause, resume, and complete twice", async () => {
    const { token } = await register("Flow User");
    await createBankQuestion();
    const created = await createInterview(token);
    const id = created.body.data.id;

    const autosave = await request(app)
      .put(`/api/interviews/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ currentIndex: 2, elapsedSeconds: 45 });
    expect(autosave.status).toBe(200);
    expect(autosave.body.data.currentIndex).toBe(2);

    const started = await request(app)
      .post(`/api/interviews/${id}/start`)
      .set("Authorization", `Bearer ${token}`);
    expect(started.status).toBe(200);
    expect(started.body.data.status).toBe("in_progress");

    const paused = await request(app)
      .post(`/api/interviews/${id}/pause`)
      .set("Authorization", `Bearer ${token}`)
      .send({ elapsedSeconds: 90 });
    expect(paused.status).toBe(200);
    expect(paused.body.data.status).toBe("paused");

    const resumed = await request(app)
      .post(`/api/interviews/${id}/resume`)
      .set("Authorization", `Bearer ${token}`);
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.status).toBe("in_progress");

    const completed = await request(app)
      .post(`/api/interviews/${id}/complete`)
      .set("Authorization", `Bearer ${token}`);
    expect(completed.status).toBe(200);
    expect(completed.body.data.status).toBe("completed");

    const again = await request(app)
      .post(`/api/interviews/${id}/complete`)
      .set("Authorization", `Bearer ${token}`);
    expect(again.status).toBe(200);
    expect(again.body.data.status).toBe("completed");
  });

  test("invalid transitions return 400 and completed cannot be started or autosaved", async () => {
    const { token } = await register("Invalid Flow");
    await createBankQuestion();
    const created = await createInterview(token);
    const id = created.body.data.id;

    const pauseDraft = await request(app)
      .post(`/api/interviews/${id}/pause`)
      .set("Authorization", `Bearer ${token}`);
    expect(pauseDraft.status).toBe(400);

    await request(app).post(`/api/interviews/${id}/start`).set("Authorization", `Bearer ${token}`);
    await request(app).post(`/api/interviews/${id}/complete`).set("Authorization", `Bearer ${token}`);

    const startComplete = await request(app)
      .post(`/api/interviews/${id}/start`)
      .set("Authorization", `Bearer ${token}`);
    expect(startComplete.status).toBe(400);

    const pauseComplete = await request(app)
      .post(`/api/interviews/${id}/pause`)
      .set("Authorization", `Bearer ${token}`);
    expect(pauseComplete.status).toBe(400);

    const autosaveComplete = await request(app)
      .put(`/api/interviews/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ elapsedSeconds: 20 });
    expect(autosaveComplete.status).toBe(400);
  });

  test("snapshot remains frozen after editing the question bank", async () => {
    const { token } = await register("Snapshot User");
    const bankQuestion = await createBankQuestion();
    const created = await createInterview(token);
    const snapshotText = created.body.data.questions[0].text;

    await Question.findByIdAndUpdate(bankQuestion.id, { text: "This bank question was changed." });

    const fetched = await request(app)
      .get(`/api/interviews/${created.body.data.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(fetched.body.data.questions[0].text).toBe(snapshotText);
  });

  test("delete removes the interview and owner only cascade", async () => {
    const { token } = await register("Delete User");
    await createBankQuestion();
    const created = await createInterview(token);

    const deleted = await request(app)
      .delete(`/api/interviews/${created.body.data.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(deleted.status).toBe(200);
    expect(await Interview.countDocuments()).toBe(0);
  });

  test("rapid-fire shortens snapshot time limits", async () => {
    const { token } = await register("Rapid User");
    await createBankQuestion();
    const created = await createInterview(token, { style: "rapid-fire", clientId: "rapid-client" });

    expect(created.body.data.questions.length).toBeGreaterThan(0);
    expect(created.body.data.questions.every((item) => item.timeLimitSeconds <= 90)).toBe(true);
  });
});
