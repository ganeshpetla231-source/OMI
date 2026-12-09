const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { ensureMongoDBService } = require("./mongodb-service");

const root = path.resolve(__dirname, "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const diagnosticsDirectory = path.join(root, "omi-diagnostics");
const logRunId = new Date().toISOString().replace(/[:.]/gu, "-");
const children = new Map();
let shuttingDown = false;
let keepAlive;
fs.mkdirSync(diagnosticsDirectory, { recursive: true });

const startupLog = fs.createWriteStream(
  path.join(diagnosticsDirectory, `startup-${logRunId}.log`),
  { flags: "a" },
);
for (const method of ["log", "warn", "error"]) {
  const original = console[method].bind(console);
  console[method] = (...values) => {
    startupLog.write(`[${new Date().toISOString()}] ${values.map(String).join(" ")}\n`);
    original(...values);
  };
}

// Windows needs a shell to run npm.cmd. Passing an argument array together with `shell: true`
// is deprecated (DEP0190), so on Windows the fixed command line is given as one string instead.
// Every argument here is a fixed word from this file, never user input.
function spawnCommand(command, args, options) {
  if (process.platform === "win32") {
    return spawn([command, ...args].join(" "), { ...options, shell: true });
  }
  return spawn(command, args, options);
}

const services = [
  {
    name: "OMI backend and MongoDB",
    url: "http://127.0.0.1:5000/api/health/database",
    ready: ({ response }) => response.ok,
    start: () => spawnCommand(npm, ["run", "dev"], {
      cwd: path.join(root, "Backend"),
      stdio: ["inherit", "pipe", "pipe"],
    }),
    failure: "Check that the configured local MongoDB service is running and accessible.",
  },
  {
    name: "Offline coach and local models",
    url: "http://127.0.0.1:4174/api/health",
    ready: ({ data }) => data?.ollama === "online"
      && data?.chatModel?.available === true
      && data?.embeddingModel?.available === true
      && data?.interviewer?.available === true,
    start: () => spawnCommand(npm, ["start"], {
      cwd: path.join(root, "project"),
      stdio: ["inherit", "pipe", "pipe"],
    }),
    failure: "Start Ollama locally and ensure the configured chat and embedding models are installed. If port 4174 is running an older OMI service, stop that terminal and rerun npm run dev.",
  },
  {
    name: "OMI frontend and API proxy",
    url: "http://127.0.0.1:5173/api/health",
    ready: ({ response, data }) => response.ok && data?.data?.database === "connected",
    start: () => spawnCommand(npm, ["--prefix", "Frontend", "run", "dev"], {
      cwd: root,
      stdio: ["inherit", "pipe", "pipe"],
    }),
    failure: "The frontend API proxy must reach the healthy OMI backend on port 5000.",
  },
];

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function probe(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { reachable: true, response, data };
  } catch {
    return { reachable: false, response: null, data: null };
  } finally {
    clearTimeout(timeout);
  }
}

function spawnTracked(name, start) {
  let child;
  try {
    child = start();
  } catch (error) {
    throw new Error(`${name} could not be started: ${error.message}`);
  }
  const safeName = name.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "");
  const log = fs.createWriteStream(
    path.join(diagnosticsDirectory, `${safeName}-${logRunId}.log`),
    { flags: "a" },
  );
  const state = { child, error: null, exited: false, log };
  children.set(name, state);
  for (const [source, destination, label] of [
    [child.stdout, process.stdout, "stdout"],
    [child.stderr, process.stderr, "stderr"],
  ]) {
    source?.on("data", (chunk) => {
      destination.write(chunk);
      log.write(`[${new Date().toISOString()}][${label}] ${chunk}`);
    });
  }
  child.once("error", (error) => {
    state.error = error;
    log.write(`[${new Date().toISOString()}][error] ${error.stack || error.message}\n`);
  });
  child.once("exit", (code, signal) => {
    state.exited = true;
    log.write(`[${new Date().toISOString()}][exit] code=${code ?? "none"} signal=${signal ?? "none"}\n`);
    if (!shuttingDown) {
      console.error(`${name} stopped unexpectedly (code ${code ?? "none"}, signal ${signal ?? "none"}).`);
      shutdown("SIGTERM", code || 1);
    }
  });
  child.once("close", () => log.end());
  return state;
}

async function waitFor(name, url, isReady, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) throw new Error("Startup was interrupted.");
    const state = children.get(name);
    if (state?.error) throw new Error(`${name} could not be started: ${state.error.message}`);
    if (state?.exited) throw new Error(`${name} exited before becoming healthy.`);
    const result = await probe(url);
    if (result.reachable && isReady(result)) return result;
    await delay(1000);
  }
  throw new Error(`${name} did not become healthy at ${url} within ${Math.round(timeoutMs / 1000)} seconds.`);
}

async function ensureService(service) {
  const existing = await probe(service.url);
  if (existing.reachable) {
    if (!service.ready(existing)) {
      throw new Error(`${service.name} is reachable but not ready. ${service.failure}`);
    }
    console.log(`[ready] ${service.name} already running at ${service.url}`);
    return;
  }

  console.log(`[start] ${service.name}`);
  spawnTracked(service.name, service.start);
  try {
    await waitFor(service.name, service.url, service.ready, 90000);
  } catch (error) {
    throw new Error(`${error.message} ${service.failure}`);
  }
  console.log(`[ready] ${service.name} health check passed`);
}

async function ensureOllama() {
  const url = "http://127.0.0.1:11434/api/tags";
  const existing = await probe(url);
  if (existing.reachable && existing.response.ok) {
    console.log("[ready] Local Ollama is responding");
    return;
  }

  console.log("[start] Local Ollama");
  const state = spawnTracked("Local Ollama", () => spawnCommand("ollama", ["serve"], {
    stdio: ["inherit", "pipe", "pipe"],
  }));
  try {
    await waitFor("Local Ollama", url, ({ response }) => response.ok, 30000);
  } catch (error) {
    if (state.error?.code === "ENOENT") {
      throw new Error("Ollama was not found on PATH. Install it from the official Ollama site, then rerun npm run dev.");
    }
    throw new Error(`${error.message} Confirm Ollama is installed and its local service can start.`);
  }
  console.log("[ready] Local Ollama health check passed");
}

function openApplication() {
  if (process.platform !== "win32") return;
  const url = "http://localhost:5173";
  const chromeCandidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
    process.env["PROGRAMFILES(X86)"] && path.join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
  ].filter(Boolean);
  const chrome = chromeCandidates.find((candidate) => fs.existsSync(candidate));
  let browserArgs = ["/c", "start", "", url];
  if (chrome) {
    const localDataDirectory = process.env.LOCALAPPDATA || process.env.USERPROFILE;
    if (!localDataDirectory) {
      console.error(`Could not locate a writable user directory for Chrome's OMI profile. Open ${url} manually.`);
      return;
    }
    const profileDirectory = path.join(localDataDirectory, "OMI", "ChromeProfile");
    try {
      fs.mkdirSync(profileDirectory, { recursive: true });
    } catch (error) {
      console.error(`Could not create OMI's dedicated Chrome profile: ${error.message}. Open ${url} manually.`);
      return;
    }
    browserArgs = [
      `--user-data-dir=${profileDirectory}`,
      "--autoplay-policy=no-user-gesture-required",
      "--no-first-run",
      "--no-default-browser-check",
      url,
    ];
  }
  const browser = spawn(chrome || "cmd.exe", browserArgs, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  browser.once("error", (error) => {
    console.error(`Could not open OMI in ${chrome ? "Google Chrome" : "the default browser"}: ${error.message}. Open ${url} manually.`);
  });
  browser.unref();
  console.log(`[open] Opening OMI in ${chrome ? "Google Chrome with its dedicated autoplay profile" : "your default browser"}: ${url}`);
}

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (keepAlive) clearInterval(keepAlive);
  for (const [name, state] of children) {
    if (!state.exited && !state.child.killed) {
      console.log(`[stop] ${name}`);
      state.child.kill(signal);
    }
    if (state.exited) state.log.end();
  }
  startupLog.end();
  process.exitCode = exitCode;
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

async function main() {
  ensureMongoDBService();
  await ensureOllama();
  for (const service of services) await ensureService(service);
  console.log("\nOMI is ready: http://localhost:5173");
  console.log("Offline PDF Coach: http://localhost:5173/interview/offline-coach");
  openApplication();
  keepAlive = setInterval(() => {}, 60000);
}

main().catch((error) => {
  console.error(`\nOMI startup failed: ${error.message}`);
  shutdown("SIGTERM", 1);
});
