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

  function loadEnv(lines) {
    return spawnSync(process.execPath, ["-e", [
      "process.env.JWT_SECRET = 'test-secret';",
      "delete process.env.ALLOW_LAN_ACCESS;",
      ...lines,
      "const env = require('./config/env');",
      "process.stdout.write(env.mongodbUri);"
    ].join(" ")], { encoding: "utf8" });
  }

  test("uses the cloud MongoDB (Atlas) as the only database", () => {
    const cloud = loadEnv([
      "process.env.NODE_ENV = 'production';",
      "process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster0.example.mongodb.net/test';"
    ]);
    expect(cloud.status).toBe(0);
    expect(cloud.stdout.trim().split("\n").pop()).toBe("mongodb+srv://user:pass@cluster0.example.mongodb.net/test");
  });

  test("rejects a database on this computer outside the automated tests", () => {
    for (const uri of ["mongodb://127.0.0.1:27017/omi", "mongodb://localhost/omi", "mongodb://[::1]:27017/omi"]) {
      const local = loadEnv(["process.env.NODE_ENV = 'production';", `process.env.MONGODB_URI = '${uri}';`]);
      expect(local.status).not.toBe(0);
      expect(local.stderr).toMatch(/cloud MongoDB \(Atlas\)/u);
    }
    const inTests = loadEnv(["process.env.NODE_ENV = 'test';", "process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/omi-test';"]);
    expect(inTests.status).toBe(0);
  });

  test("rejects non-loopback binds unless LAN access is explicit", () => {
    const remoteBind = loadEnv([
      "process.env.NODE_ENV = 'test';",
      "process.env.MONGODB_URI = 'mongodb+srv://cluster0.example.mongodb.net/test';",
      "process.env.HOST = '0.0.0.0';"
    ]);
    expect(remoteBind.status).not.toBe(0);
    expect(remoteBind.stderr).toMatch(/ALLOW_LAN_ACCESS=true/u);
  });
});
