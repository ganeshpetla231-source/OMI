const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { GridFSBucket } = require("mongodb");
const { MongoMemoryServer } = require("mongodb-memory-server");
const User = require("../models/User");
const Note = require("../models/Note");
const Resume = require("../models/Resume");
const SyncTombstone = require("../models/SyncTombstone");
const { createAtlasSyncService } = require("../services/atlasSyncService");
const atlasSyncService = require("../services/atlasSyncService");
const authService = require("../services/authService");
const { recordDeletions } = require("../services/syncTombstones");

let localMongo;
let atlasMongo;
let atlasConnection;
let service;
let AtlasUser;
let AtlasNote;
let AtlasResume;
let AtlasTombstone;
let temporaryUploadDirectory;

async function createUser(Model, { name, email }) {
  return Model.create({
    name,
    email,
    passwordHash: await bcrypt.hash("Password1", 4)
  });
}

beforeAll(async () => {
  localMongo = await MongoMemoryServer.create();
  await mongoose.connect(localMongo.getUri());
  atlasMongo = await MongoMemoryServer.create();
  atlasConnection = await mongoose.createConnection(atlasMongo.getUri()).asPromise();
  AtlasUser = atlasConnection.model("User", User.schema, User.collection.name);
  AtlasNote = atlasConnection.model("Note", Note.schema, Note.collection.name);
  AtlasResume = atlasConnection.model("Resume", Resume.schema, Resume.collection.name);
  AtlasTombstone = atlasConnection.model("SyncTombstone", SyncTombstone.schema, SyncTombstone.collection.name);
});

afterAll(async () => {
  await service?.stop();
  if (temporaryUploadDirectory) {
    await fs.rm(temporaryUploadDirectory, { recursive: true, force: true });
  }
  await atlasConnection.close();
  await mongoose.disconnect();
  await localMongo.stop();
  await atlasMongo.stop();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Note.deleteMany({}),
    Resume.deleteMany({}),
    SyncTombstone.deleteMany({}),
    AtlasUser.deleteMany({}),
    AtlasNote.deleteMany({}),
    AtlasResume.deleteMany({}),
    AtlasTombstone.deleteMany({})
  ]);
  await Promise.all([
    atlasConnection.db.collection("omiResumeFiles.files").deleteMany({}),
    atlasConnection.db.collection("omiResumeFiles.chunks").deleteMany({})
  ]);
  if (temporaryUploadDirectory) {
    await fs.rm(temporaryUploadDirectory, { recursive: true, force: true });
    temporaryUploadDirectory = null;
  }
  await service?.stop();
});

describe("Atlas synchronization", () => {
  test("pushes only owner data idempotently and gives local updates priority", async () => {
    const owner = await createUser(User, { name: "Local Owner", email: "local@example.com" });
    const other = await createUser(User, { name: "Other Owner", email: "other@example.com" });
    const note = await Note.create({ user: owner.id, title: "First title", content: "Local content" });
    await Note.create({ user: other.id, title: "Private", content: "Other user's content" });
    temporaryUploadDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "omi-atlas-push-"));
    const pdfPath = path.join(temporaryUploadDirectory, "local-resume.pdf");
    await fs.writeFile(pdfPath, "local-pdf-content");
    const resume = await Resume.create({
      user: owner.id,
      originalName: "resume.pdf",
      storedName: "local-resume.pdf",
      mimeType: "application/pdf",
      sizeBytes: 17,
      filePath: pdfPath,
      extractedText: "local resume text"
    });
    await AtlasUser.create({
      _id: owner._id,
      name: "Old Cloud Name",
      email: owner.email,
      passwordHash: "old-hash"
    });

    service = createAtlasSyncService({ uri: atlasMongo.getUri(), connectionTimeoutMs: 1000 });
    await expect(service.syncOnce()).resolves.toMatchObject({ connected: true, syncedUsers: 2 });
    note.title = "Local wins";
    await note.save();
    await service.syncOnce();

    await expect(AtlasNote.countDocuments({})).resolves.toBe(2);
    await expect(AtlasResume.countDocuments({ user: owner._id })).resolves.toBe(1);
    await expect(AtlasNote.findById(note._id).lean()).resolves.toMatchObject({
      title: "Local wins",
      user: owner._id
    });
    await expect(AtlasNote.findOne({ user: other._id }).lean()).resolves.toMatchObject({
      title: "Private"
    });
    await expect(AtlasUser.findById(owner._id).lean()).resolves.toMatchObject({
      name: "Local Owner",
      email: owner.email
    });
    const uploadedFile = await new GridFSBucket(atlasConnection.db, {
      bucketName: "omiResumeFiles"
    }).find({ _id: resume._id }).next();
    expect(uploadedFile.metadata.ownerId).toBe(owner.id);
    const chunks = [];
    for await (const chunk of new GridFSBucket(atlasConnection.db, {
      bucketName: "omiResumeFiles"
    }).openDownloadStream(resume._id)) {
      chunks.push(chunk);
    }
    expect(Buffer.concat(chunks).toString()).toBe("local-pdf-content");

    await recordDeletions(owner._id, "Note", [note._id]);
    await note.deleteOne();
    await service.syncOnce();
    await service.syncOnce();
    await expect(AtlasNote.findById(note._id)).resolves.not.toBeNull();
    await expect(AtlasTombstone.countDocuments({
      ownerId: owner._id,
      model: "Note",
      documentId: note.id
    })).resolves.toBe(1);
  });

  test("imports only the verified Atlas user's data and honors deletion tombstones", async () => {
    const owner = await createUser(AtlasUser, { name: "Atlas Owner", email: "atlas@example.com" });
    const other = await createUser(AtlasUser, { name: "Other Owner", email: "other-atlas@example.com" });
    const keep = await AtlasNote.create({ user: owner.id, title: "Keep", content: "Owned content" });
    await AtlasNote.create({ user: other.id, title: "Private", content: "Must not import" });
    const removed = await AtlasNote.create({ user: owner.id, title: "Removed", content: "Do not restore" });
    const resume = await AtlasResume.create({
      user: owner.id,
      originalName: "resume.pdf",
      storedName: "resume.pdf",
      mimeType: "application/pdf",
      sizeBytes: 11,
      filePath: "not-a-local-path",
      extractedText: "resume text"
    });
    const fileBucket = new GridFSBucket(atlasConnection.db, { bucketName: "omiResumeFiles" });
    const upload = fileBucket.openUploadStreamWithId(resume._id, "resume.pdf", {
      metadata: { ownerId: owner.id, resumeId: resume.id }
    });
    const uploadFinished = new Promise((resolve, reject) => {
      upload.once("finish", resolve);
      upload.once("error", reject);
    });
    upload.end(Buffer.from("pdf-content"));
    await uploadFinished;
    await AtlasTombstone.create({
      ownerId: owner._id,
      model: "Note",
      documentId: removed.id
    });

    temporaryUploadDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "omi-atlas-import-"));
    service = createAtlasSyncService({
      uri: atlasMongo.getUri(),
      connectionTimeoutMs: 1000,
      uploadDirectory: temporaryUploadDirectory
    });
    const importSpy = jest.spyOn(atlasSyncService, "importAtlasAccount")
      .mockImplementation((email, password) => service.importAtlasAccount(email, password));
    try {
      await expect(authService.login({ email: owner.email, password: "wrong-password" }))
        .rejects.toMatchObject({ statusCode: 401 });
      const login = await authService.login({ email: owner.email, password: "Password1" });
      expect(login.user.email).toBe(owner.email);
      expect(login.token).toEqual(expect.any(String));
    } finally {
      importSpy.mockRestore();
    }
    await expect(Note.find({ user: owner._id }).select("title").lean()).resolves.toEqual([
      expect.objectContaining({ title: "Keep" })
    ]);
    await expect(Note.findById(keep._id)).resolves.not.toBeNull();
    await expect(Note.findById(removed._id)).resolves.toBeNull();
    const importedResume = await Resume.findById(resume._id).select("+extractedText");
    expect(await fs.readFile(importedResume.filePath, "utf8")).toBe("pdf-content");
    expect(importedResume.extractedText).toBe("resume text");
  });

  test("an invalid or unavailable Atlas URI does not throw", async () => {
    service = createAtlasSyncService({ uri: "not-a-valid-mongodb-uri", connectionTimeoutMs: 100 });
    await expect(service.syncOnce()).resolves.toEqual({ connected: false, syncedUsers: 0 });
  });
});
