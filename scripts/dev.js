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
