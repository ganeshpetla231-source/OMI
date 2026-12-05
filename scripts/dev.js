const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
<<<<<<< HEAD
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

const services = [
  {
    name: "OMI backend and MongoDB",
    url: "http://127.0.0.1:5000/api/health/database",
    ready: ({ response }) => response.ok,
    start: () => spawn(npm, ["run", "dev"], {
      cwd: path.join(root, "Backend"),
      stdio: ["inherit", "pipe", "pipe"],
      shell: process.platform === "win32",
    }),
    failure: "Check that the configured local MongoDB service is running and accessible.",
  },
  {
    name: "Offline coach and local models",
    url: "http://127.0.0.1:4174/api/health",
    ready: ({ data }) => data?.ollama === "online"
      && data?.chatModel?.available === true
      && data?.embeddingModel?.available === true,
    start: () => spawn(npm, ["start"], {
      cwd: path.join(root, "project"),
      stdio: ["inherit", "pipe", "pipe"],
      shell: process.platform === "win32",
    }),
    failure: "Start Ollama locally and ensure the configured chat and embedding models are installed.",
  },
  {
    name: "OMI frontend and API proxy",
    url: "http://127.0.0.1:5173/api/health",
    ready: ({ response, data }) => response.ok && data?.data?.database === "connected",
    start: () => spawn(npm, ["--prefix", "Frontend", "run", "dev"], {
      cwd: root,
      stdio: ["inherit", "pipe", "pipe"],
      shell: process.platform === "win32",
    }),
    failure: "The frontend API proxy must reach the healthy OMI backend on port 5000.",
  },
=======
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
>>>>>>> origin/feature/balakrishna
];

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function ensureMongoDBService() {
  if (process.platform !== "win32") return;
  const query = spawnSync("sc.exe", ["query", "MongoDB"], { encoding: "utf8", windowsHide: true });
  if (query.error) throw new Error(`Could not check the MongoDB Windows service: ${query.error.message}`);
  const queryOutput = `${query.stdout || ""}\n${query.stderr || ""}`;
  if (query.status !== 0) {
    throw new Error("The MongoDB Windows service was not found. Install/configure local MongoDB before starting OMI.");
  }
  if (/STATE\s*:\s*4\s+RUNNING/iu.test(queryOutput)) {
    console.log("[ready] Local MongoDB Windows service is running");
    return;
  }

  console.log("[start] Local MongoDB Windows service");
  const started = spawnSync("sc.exe", ["start", "MongoDB"], { encoding: "utf8", windowsHide: true });
  const startOutput = `${started.stdout || ""}\n${started.stderr || ""}`;
  if (started.error || (started.status !== 0 && !/already (?:been )?(?:started|running)/iu.test(startOutput))) {
    const detail = started.error?.message || startOutput.trim();
    const permissionHelp = /access is denied|error 5/iu.test(detail)
      ? " Open Windows Services as an administrator and start MongoDB."
      : "";
    throw new Error(`Could not start the MongoDB Windows service.${permissionHelp} ${detail}`.trim());
  }
  console.log("[ready] Local MongoDB Windows service started");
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
  const state = spawnTracked("Local Ollama", () => spawn("ollama", ["serve"], {
    stdio: ["inherit", "pipe", "pipe"],
    shell: process.platform === "win32",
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
  keepAlive = setInterval(() => {}, 60000);
}

main().catch((error) => {
  console.error(`\nOMI startup failed: ${error.message}`);
  shutdown("SIGTERM", 1);
});
