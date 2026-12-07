const env = require("../config/env");
const { connectDatabase } = require("../config/db");
const mongoose = require("mongoose");
const seedAdmin = require("./adminSeeder");
const logger = require("../utils/logger");
const Category = require("../models/Category");
const JobRole = require("../models/JobRole");
const Skill = require("../models/Skill");
const Question = require("../models/Question");
const categories = require("./data/categories.json");
const roles = require("./data/roles.json");
const skills = require("./data/skills.json");
const legacyBaseQuestions = require("./data/questions.json");
const legacyLanguageQuestions = require("./data/languages.json");
const questionBank = require("../../Frontend/src/assets/seed/questions.bank.en.json");
const localizedQuestionBank = require("../../Frontend/src/assets/seed/questions.localized.json");

async function seedData() {
  await Category.bulkWrite(categories.map((item) => ({
    updateOne: { filter: { key: item.key }, update: { $set: item }, upsert: true }
  })));
  await JobRole.bulkWrite(roles.map((item) => ({
    updateOne: { filter: { key: item.key }, update: { $set: item }, upsert: true }
  })));
  await Skill.bulkWrite(skills.map((item) => ({
    updateOne: { filter: { key: item.key }, update: { $set: item }, upsert: true }
  })));

  const legacySeedKeys = legacyBaseQuestions.flatMap((base) => roles.flatMap((role) => (
    Array.from({ length: 4 }, (_, variant) => `${base.key}-${role.key}-${variant}`)
  )))
    .concat(roles.flatMap((role) => (
      Array.from({ length: 4 }, (_, variant) => `technical-api-idempotency-${role.key}-${variant}`)
    )))
    .concat(legacyLanguageQuestions.map((item, index) => `${item.language}-question-${index + 1}`));
  await Question.deleteMany({ source: "seed", seedKey: { $in: legacySeedKeys } });

  const generated = [...questionBank, ...localizedQuestionBank].map((item) => ({
    ...item,
    seedKey: item.id,
    source: "seed"
  }));

  await Question.bulkWrite(generated.map((item) => ({
    updateOne: {
      filter: { seedKey: item.seedKey },
      update: { $set: item },
      upsert: true
    }
  })));
  logger.info("Seeding complete");
}

async function seedDatabase() {
  await connectDatabase(env.mongodbUri);
  await seedAdmin();
  await seedData();
  logger.info("Database seeding complete");
  await mongoose.disconnect();
}

if (require.main === module) {
  seedDatabase().catch(async (error) => {
    logger.error("Seeding failed", error);
    await mongoose.disconnect();
    process.exit(1);
  });
}

module.exports = { seedData, seedDatabase };
