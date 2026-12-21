require("dotenv").config();

const isTest = process.env.NODE_ENV === "test";
const required = ["JWT_SECRET", "MONGODB_URI"];
const defaultClientUrls = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174"
];

function validateLocalMongoUri(uri) {
  if (!uri.startsWith("mongodb://") && !uri.startsWith("mongodb+srv://")) {
    throw new Error("MONGODB_URI must use mongodb:// or mongodb+srv://");
  }
  if (process.env.MONGODB_ALLOW_REMOTE === "true") return;
  if (!uri.startsWith("mongodb://")) {
    throw new Error("MONGODB_URI must use a local mongodb:// server; set MONGODB_ALLOW_REMOTE=true for hosted MongoDB");
  }
  const authority = uri.slice("mongodb://".length).split(/[/?#]/u, 1)[0];
  const hosts = authority.slice(authority.lastIndexOf("@") + 1).split(",");
  const isLoopback = hosts.length > 0 && hosts.every((entry) => {
    const host = entry.startsWith("[")
      ? entry.slice(1, entry.indexOf("]"))
      : entry.split(":")[0];
    return ["localhost", "127.0.0.1", "::1"].includes(host.toLowerCase());
  });
  if (!isLoopback) {
    throw new Error("MONGODB_URI must point only to localhost, 127.0.0.1, or ::1");
  }
}

for (const name of required) {
  if (isTest && !process.env[name]) continue;
  if (!process.env[name]) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

const mongodbUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/omi-test";
validateLocalMongoUri(mongodbUri);

const maxFileSizeMb = Number(process.env.MAX_FILE_SIZE_MB || 500);
if (!Number.isSafeInteger(maxFileSizeMb) || maxFileSizeMb < 500) {
  throw new Error("MAX_FILE_SIZE_MB must be an integer of at least 500");
}

const ollamaUrl = new URL(process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434");
if (!["localhost", "127.0.0.1", "[::1]"].includes(ollamaUrl.hostname)) {
  throw new Error("OLLAMA_BASE_URL must point to a local Ollama server");
}

const host = process.env.HOST || "127.0.0.1";
if (
  !["localhost", "127.0.0.1", "::1"].includes(host.toLowerCase())
  && process.env.ALLOW_LAN_ACCESS !== "true"
) {
  throw new Error("HOST must be a loopback address unless ALLOW_LAN_ACCESS=true");
}

const env = Object.freeze({
  port: Number(process.env.PORT || 5000),
  host,
  mongodbUri,
  jwtSecret: process.env.JWT_SECRET || "phase-zero-test-secret-not-for-production",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  clientUrl: process.env.CLIENT_URL || "http://localhost:5173",
  clientUrls: [...new Set([
    ...defaultClientUrls,
    ...(process.env.CLIENT_URLS || "").split(","),
    process.env.CLIENT_URL || ""
  ].map((value) => value.trim()).filter(Boolean))],
  nodeEnv: process.env.NODE_ENV || "development",
  maxFileSizeMb,
  mongodbAtlasUri: process.env.MONGODB_ATLAS_URI || "",
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || "",
    apiKey: process.env.CLOUDINARY_API_KEY || "",
    apiSecret: process.env.CLOUDINARY_API_SECRET || ""
  },
  ollamaBaseUrl: ollamaUrl.origin,
  ollamaChatModel: process.env.OLLAMA_CHAT_MODEL || "qwen3:4b",
  adminEmail: process.env.ADMIN_EMAIL || "",
  adminPassword: process.env.ADMIN_PASSWORD || ""
});

module.exports = env;
