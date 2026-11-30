const mongoose = require("mongoose");
const env = require("../config/env");
const { connectDatabase } = require("../config/db");
const { seedData } = require("./index");
const logger = require("../utils/logger");

async function seedQuestions() {
  try {
    await connectDatabase(env.mongodbUri);
    await seedData();
    logger.info("Question bank seeding complete");
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  seedQuestions().catch((error) => {
    logger.error("Question bank seeding failed", error);
    process.exitCode = 1;
  });
}

module.exports = { seedQuestions };
