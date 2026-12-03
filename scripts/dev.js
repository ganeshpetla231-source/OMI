const { spawn } = require("node:child_process");
const net = require("node:net");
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

function trackProcess(child) {
  child.on("exit", (code) => {
    if (!shuttingDown) shutdown(code === 0 ? "SIGTERM" : "SIGTERM");
  });
}

function isOfflineCoachRunning() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: 4174 });
    socket.setTimeout(1000);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of processes) {
    if (!child.killed) child.kill(signal);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

for (const child of processes) trackProcess(child);

isOfflineCoachRunning().then((running) => {
  if (running || shuttingDown) return;
  const child = spawn(npm, ["start"], {
    cwd: path.join(root, "project"),
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  processes.push(child);
  trackProcess(child);
}).catch((error) => {
  console.error("Could not check the offline coach service:", error);
  shutdown("SIGTERM");
});
