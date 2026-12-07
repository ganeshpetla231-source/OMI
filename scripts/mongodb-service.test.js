const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ensureMongoDBService } = require("./mongodb-service");

const stoppedService = "SERVICE_NAME: MongoDB\n        STATE              : 1  STOPPED";
const runningService = "SERVICE_NAME: MongoDB\n        STATE              : 4  RUNNING";

test("starts a stopped MongoDB service through UAC when direct start is denied", () => {
  const calls = [];
  const runSync = (command, args) => {
    calls.push({ command, args });
    if (args[0] === "query") {
      return { status: 0, stdout: calls.filter((call) => call.args[0] === "query").length === 1 ? stoppedService : runningService };
    }
    if (command === "sc.exe") return { status: 5, stdout: "[SC] StartService FAILED 5: Access is denied." };
    if (command === "powershell.exe") return { status: 0, stdout: "" };
    throw new Error(`Unexpected process: ${command}`);
  };

  assert.doesNotThrow(() => ensureMongoDBService({ platform: "win32", runSync }));
  assert.equal(calls.filter((call) => call.command === "powershell.exe").length, 1);
  assert.match(calls.find((call) => call.command === "powershell.exe").args[2], /-Verb RunAs/u);
});

test("reports when the UAC request is canceled", () => {
  let queryCount = 0;
  const runSync = (command, args) => {
    if (args[0] === "query") {
      queryCount += 1;
      return { status: 0, stdout: queryCount === 1 ? stoppedService : stoppedService };
    }
    if (command === "sc.exe") return { status: 5, stdout: "Access is denied." };
    if (command === "powershell.exe") return { status: 1, stderr: "The operation was canceled by the user." };
    throw new Error(`Unexpected process: ${command}`);
  };

  assert.throws(
    () => ensureMongoDBService({ platform: "win32", runSync }),
    /Windows administrator approval was canceled/u
  );
});
