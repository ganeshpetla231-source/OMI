const dns = require("node:dns");
const { spawnSync } = require("node:child_process");
const https = require("node:https");
const net = require("node:net");

describe("offline network guard", () => {
  test("blocks and logs non-local fetch and HTTP requests", async () => {
    await expect(fetch("https://example.com")).rejects.toMatchObject({
      code: "OFFLINE_NETWORK_BLOCKED"
    });
    try {
      https.request("https://example.com");
      throw new Error("Expected the offline network guard to block HTTPS.");
    } catch (error) {
      expect(error.code).toBe("OFFLINE_NETWORK_BLOCKED");
    }
    try {
      net.connect(443, "example.com");
      throw new Error("Expected the offline network guard to block the socket.");
    } catch (error) {
      expect(error.code).toBe("OFFLINE_NETWORK_BLOCKED");
    }
    await expect(dns.promises.lookup("example.com")).rejects.toMatchObject({
      code: "OFFLINE_NETWORK_BLOCKED"
    });
    await expect(dns.promises.resolve4("example.com")).rejects.toMatchObject({
      code: "OFFLINE_NETWORK_BLOCKED"
    });
  });

  test("allows loopback requests", async () => {
    const response = await fetch("http://127.0.0.1:1").catch((error) => error);
    expect(response.code).not.toBe("OFFLINE_NETWORK_BLOCKED");
  });

  test("rejects hosted databases and non-loopback binds unless LAN access is explicit", () => {
    const remoteDatabase = spawnSync(process.execPath, ["-e", [
      "process.env.NODE_ENV = 'test';",
      "process.env.JWT_SECRET = 'test-secret';",
      "process.env.MONGODB_URI = 'mongodb+srv://cluster.example.test/omi';",
      "require('./config/env');"
    ].join(" ")], { encoding: "utf8" });
    expect(remoteDatabase.status).not.toBe(0);
    expect(remoteDatabase.stderr).toMatch(/local mongodb:\/\/ server/u);

    const remoteBind = spawnSync(process.execPath, ["-e", [
      "process.env.NODE_ENV = 'test';",
      "process.env.JWT_SECRET = 'test-secret';",
      "process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/omi';",
      "process.env.HOST = '0.0.0.0';",
      "delete process.env.ALLOW_LAN_ACCESS;",
      "require('./config/env');"
    ].join(" ")], { encoding: "utf8" });
    expect(remoteBind.status).not.toBe(0);
    expect(remoteBind.stderr).toMatch(/ALLOW_LAN_ACCESS=true/u);
  });

  test("accepts an optional Atlas URI without weakening the local primary URI rule", () => {
    const optionalAtlas = spawnSync(process.execPath, ["-e", [
      "process.env.NODE_ENV = 'test';",
      "process.env.JWT_SECRET = 'test-secret';",
      "process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/omi';",
      "process.env.MONGODB_ATLAS_URI = 'not-a-valid-mongodb-uri';",
      "const env = require('./config/env');",
      "if (env.mongodbAtlasUri !== 'not-a-valid-mongodb-uri') process.exit(1);"
    ].join(" ")], { encoding: "utf8" });
    expect(optionalAtlas.status).toBe(0);
  });

  test("allows a hosted MongoDB URI only when remote access is explicitly enabled", () => {
    const remoteDatabase = spawnSync(process.execPath, ["-e", [
      "process.env.NODE_ENV = 'test';",
      "process.env.JWT_SECRET = 'test-secret';",
      "process.env.MONGODB_URI = 'mongodb+srv://cluster.example.test/omi';",
      "process.env.MONGODB_ALLOW_REMOTE = 'true';",
      "const env = require('./config/env');",
      "if (env.mongodbUri !== process.env.MONGODB_URI) process.exit(1);"
    ].join(" ")], { encoding: "utf8" });
    expect(remoteDatabase.status).toBe(0);
  });
});
