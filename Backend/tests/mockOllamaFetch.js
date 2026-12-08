let questionNumber = 0;

function mockOllamaFetch() {
  questionNumber = 0;
  jest.spyOn(global, "fetch").mockImplementation(async (_url, options = {}) => {
    questionNumber += 1;
    const body = JSON.parse(options.body || "{}");
    const questionNumberFromPrompt = body.messages?.[1]?.content?.match(/"interviewQuestionNumber":(\d+)/)?.[1] || questionNumber;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          content: JSON.stringify({
            text: `Original locally generated question ${questionNumberFromPrompt} attempt ${questionNumber}?`,
            skill: "Problem Solving",
            expectedAnswer: "Explain the approach, actions, and result.",
            keywords: ["approach", "actions", "result"],
          }),
        },
      }),
    };
  });
}

module.exports = mockOllamaFetch;
