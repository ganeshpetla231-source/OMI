const { spawn } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const backend = path.join(root, "Backend");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const processes = [
  spawn(npm, ["run", "dev"], {
    cwd: backend,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      JWT_SECRET: process.env.JWT_SECRET || "development-only-secret-change-before-production",
      MONGODB_URI: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/omi",
      CLIENT_URL: process.env.CLIENT_URL || "http://localhost:5173",
      CLIENT_URLS: process.env.CLIENT_URLS || "http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174",
    },
  }),
  spawn(npm, ["--prefix", "Frontend", "run", "dev"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  }),
];

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of processes) {
    if (!child.killed) child.kill(signal);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

for (const child of processes) {
  child.on("exit", (code) => {
    if (!shuttingDown) shutdown(code === 0 ? "SIGTERM" : "SIGTERM");
  });
}
