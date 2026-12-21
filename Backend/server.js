const env = require("./config/env");
const app = require("./app");
const { connectDatabase } = require("./config/db");
const logger = require("./utils/logger");
const cloudinarySyncService = require("./services/cloudinarySyncService");

let server;

async function start() {
  await connectDatabase(env.mongodbUri);
  server = app.listen(env.port, env.host, () => {
    logger.info(`OMI API listening on ${env.host}:${env.port}`);
    cloudinarySyncService.start();
  });
  server.requestTimeout = 60 * 60 * 1000;
  server.headersTimeout = 60 * 1000;
  server.timeout = 0;
}

app.get("/", (req, res) => {
    res.status(200).send("OMI Backend is running!");
});

async function shutdown(signal) {
  logger.info(`${signal} received, shutting down`);
  await cloudinarySyncService.stop();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  const mongoose = require("mongoose");
  await mongoose.disconnect();
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

start().catch((error) => {
  logger.error("Server failed to start", error);
  process.exit(1);
});
