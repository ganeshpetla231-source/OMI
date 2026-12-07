const { spawnSync } = require("node:child_process");

function ensureMongoDBService({ platform = process.platform, runSync = spawnSync } = {}) {
  if (platform !== "win32") return;
  const query = runSync("sc.exe", ["query", "MongoDB"], { encoding: "utf8", windowsHide: true });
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
  const started = runSync("sc.exe", ["start", "MongoDB"], { encoding: "utf8", windowsHide: true });
  const startOutput = `${started.stdout || ""}\n${started.stderr || ""}`;
  if (!started.error && started.status === 0) {
    console.log("[ready] Local MongoDB Windows service started");
    return;
  }
  if (/already (?:been )?(?:started|running)/iu.test(startOutput)) {
    console.log("[ready] Local MongoDB Windows service is running");
    return;
  }

  if (/access is denied|error 5/iu.test(startOutput)) {
    console.log("[permission] Requesting Windows administrator approval to start MongoDB");
    const elevationCommand = "$process = Start-Process -FilePath 'sc.exe' -ArgumentList 'start MongoDB' -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $process.ExitCode";
    const elevatedStart = runSync("powershell.exe", ["-NoProfile", "-Command", elevationCommand], {
      encoding: "utf8",
      windowsHide: true,
    });
    const confirmation = runSync("sc.exe", ["query", "MongoDB"], { encoding: "utf8", windowsHide: true });
    const confirmationOutput = `${confirmation.stdout || ""}\n${confirmation.stderr || ""}`;
    if (!confirmation.error && confirmation.status === 0 && /STATE\s*:\s*4\s+RUNNING/iu.test(confirmationOutput)) {
      console.log("[ready] Local MongoDB Windows service started");
      return;
    }

    const elevationOutput = `${elevatedStart.stdout || ""}\n${elevatedStart.stderr || ""}`.trim();
    const detail = elevatedStart.error?.message || elevationOutput;
    const canceled = /cancel(?:ed|led)|denied/iu.test(detail);
    throw new Error(canceled
      ? "Windows administrator approval was canceled. Approve the UAC prompt to let npm run dev start MongoDB."
      : `MongoDB did not start after requesting Windows administrator approval. ${detail}`.trim());
  }

  if (started.error || started.status !== 0) {
    const detail = started.error?.message || startOutput.trim();
    throw new Error(`Could not start the MongoDB Windows service. ${detail}`.trim());
  }
}

module.exports = { ensureMongoDBService };
