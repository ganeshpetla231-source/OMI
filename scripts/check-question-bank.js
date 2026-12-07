const skills = require("../Backend/seeders/data/skills.json");
const questions = require("../Frontend/src/assets/seed/questions.bank.en.json");

const zeroQuestionSkills = skills
  .map((skill) => skill.label)
  .filter((skill) => !questions.some((question) => question.skill === skill));

if (zeroQuestionSkills.length) {
  for (const skill of zeroQuestionSkills) console.warn(`[question bank] No seeded questions for skill: ${skill}`);
} else {
  console.log(`[question bank] ${skills.length} skills have seeded questions.`);
}
