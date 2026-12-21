const request = require("supertest");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const app = require("../app");
const env = require("../config/env");
const deviceUploads = require("../services/deviceUploadService");

let mongo;
const uploaded = [];
const deleted = [];

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  deviceUploads.setCloudStorageForTests(null);
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  uploaded.length = 0;
  deleted.length = 0;
  deviceUploads.setCloudStorageForTests({
    configured: true,
    async uploadFile(filePath, options) {
      uploaded.push({ filePath, ...options });
      return { publicId: `omi/${options.kind}/owner/${options.assetId}`, resourceType: options.resourceType };
    },
    async deleteFile(asset) {
      deleted.push(asset);
    }
  });
});

async function register(client) {
  const response = await request(app).post("/api/auth/register").send({
    name: "Phone User",
    email: `phone${Date.now()}${Math.random().toString(16).slice(2)}@example.com`,
    password: "Password1",
    ...(client ? { client } : {})
  });
  expect(response.status).toBe(201);
  return response.body.data.token;
}

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

describe("Android sessions", () => {
  test("the Android app receives a long-lived session token", async () => {
    const webToken = jwt.decode(await register());
    const phoneToken = jwt.decode(await register("android"));
    const day = 24 * 60 * 60;
    expect(webToken.exp - webToken.iat).toBeLessThanOrEqual(8 * day);
    expect(phoneToken.exp - phoneToken.iat).toBeGreaterThan(365 * day);
    expect(env.mobileJwtExpiresIn).toBeTruthy();
  });

  test("login honours the Android client too", async () => {
    const email = `login${Date.now()}@example.com`;
    await request(app).post("/api/auth/register").send({ name: "Login User", email, password: "Password1" });
    const response = await request(app).post("/api/auth/login").send({ email, password: "Password1", client: "android" });
    expect(response.status).toBe(200);
    const token = jwt.decode(response.body.data.token);
    expect(token.exp - token.iat).toBeGreaterThan(365 * 24 * 60 * 60);
  });
});

describe("device uploads", () => {
  test("requires authentication", async () => {
    const response = await request(app).post("/api/device-uploads").field("kind", "offline-coach-pdf");
    expect(response.status).toBe(401);
  });

  test("backs up an offline coach PDF once, even when the phone retries", async () => {
    const token = await register("android");
    const send = () => request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${token}`)
      .field("kind", "offline-coach-pdf")
      .field("assetId", "doc-123")
      .field("name", "Notes.pdf")
      .attach("file", pdf, { filename: "Notes.pdf", contentType: "application/pdf" });

    const first = await send();
    expect(first.status).toBe(201);
    expect(first.body.data.publicId).toBe("omi/offline-coach-pdf/owner/doc-123");
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).toMatchObject({ kind: "offline-coach-pdf", assetId: "doc-123", resourceType: "raw", extension: "pdf" });

    const retry = await send();
    expect(retry.status).toBe(200);
    expect(retry.body.data.duplicate).toBe(true);
    expect(uploaded).toHaveLength(1);

    const list = await request(app).get("/api/device-uploads").set("Authorization", `Bearer ${token}`);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ kind: "offline-coach-pdf", assetId: "doc-123", name: "Notes.pdf" });
  });

  test("rejects files that do not match their kind", async () => {
    const token = await register("android");
    const response = await request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${token}`)
      .field("kind", "offline-coach-pdf")
      .field("assetId", "doc-1")
      .attach("file", Buffer.from("not a pdf"), { filename: "x.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(415);
    expect(uploaded).toHaveLength(0);
  });

  test("rejects an unknown kind and an invalid asset id", async () => {
    const token = await register("android");
    const badKind = await request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${token}`)
      .field("kind", "video")
      .field("assetId", "a1")
      .attach("file", pdf, { filename: "x.pdf", contentType: "application/pdf" });
    expect(badKind.status).toBe(400);
    const badId = await request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${token}`)
      .field("kind", "offline-coach-pdf")
      .field("assetId", "../../etc")
      .attach("file", pdf, { filename: "x.pdf", contentType: "application/pdf" });
    expect(badId.status).toBe(400);
  });

  test("backs up a recorded interview answer", async () => {
    const token = await register("android");
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(32)]);
    const response = await request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${token}`)
      .field("kind", "interview-audio")
      .field("assetId", "a0b1c2")
      .attach("file", wav, { filename: "a.wav", contentType: "audio/wav" });
    expect(response.status).toBe(201);
    expect(uploaded[0]).toMatchObject({ kind: "interview-audio", resourceType: "video" });
  });

  test("removes a backed-up file from the cloud, and only for its owner", async () => {
    const owner = await register("android");
    const stranger = await register("android");
    await request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${owner}`)
      .field("kind", "offline-coach-pdf")
      .field("assetId", "doc-9")
      .attach("file", pdf, { filename: "a.pdf", contentType: "application/pdf" });

    const denied = await request(app).delete("/api/device-uploads/offline-coach-pdf/doc-9").set("Authorization", `Bearer ${stranger}`);
    expect(denied.status).toBe(404);
    expect(deleted).toHaveLength(0);

    const removed = await request(app).delete("/api/device-uploads/offline-coach-pdf/doc-9").set("Authorization", `Bearer ${owner}`);
    expect(removed.status).toBe(200);
    expect(deleted).toEqual([{ publicId: "omi/offline-coach-pdf/owner/doc-9", resourceType: "raw" }]);
  });

  test("reports unavailable cloud storage so the phone keeps the file and retries", async () => {
    deviceUploads.setCloudStorageForTests({ configured: false });
    const token = await register("android");
    const response = await request(app)
      .post("/api/device-uploads")
      .set("Authorization", `Bearer ${token}`)
      .field("kind", "offline-coach-pdf")
      .field("assetId", "doc-2")
      .attach("file", pdf, { filename: "a.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(503);
  });
});
