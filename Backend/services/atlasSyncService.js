const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const { GridFSBucket } = require("mongodb");
const env = require("../config/env");
const logger = require("../utils/logger");
const User = require("../models/User");
const SyncTombstone = require("../models/SyncTombstone");
const localModels = [
  require("../models/Interview"),
  require("../models/Answer"),
  require("../models/Report"),
  require("../models/Note"),
  require("../models/Resume"),
  require("../models/Settings"),
  require("../models/Question")
];

const RESUME_BUCKET = "omiResumeFiles";
const SYNC_INTERVAL_MS = 15000;
const MAX_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const syncedModels = [
  { model: User, ownerField: null },
  { model: localModels[0], ownerField: "user" },
  { model: localModels[1], ownerField: "user" },
  { model: localModels[2], ownerField: "user" },
  { model: localModels[3], ownerField: "user" },
  { model: localModels[4], ownerField: "user" },
  { model: localModels[5], ownerField: "user" },
  { model: localModels[6], ownerField: "ownerId" }
];

function idString(value) {
  return value == null ? "" : String(value);
}

function isOwnedBy(value, ownerId) {
  return idString(value) === idString(ownerId);
}

function tombstoneKey(modelName, documentId) {
  return `${modelName}:${idString(documentId)}`;
}

function atlasFailureMessage(error) {
  const message = String(error?.message || "").toLowerCase();
  if (
    error?.code === 8000
    || /authentication failed|bad auth|auth failed/u.test(message)
  ) {
    return "Atlas authentication was rejected. Check the Atlas database username, password, and authSource; local MongoDB remains available and sync will retry.";
  }
  if (/enotfound|eai_again|dns|timed out|server selection|connection refused/u.test(message)) {
    return "Atlas is unreachable. Check internet access and the Atlas network access list; local MongoDB remains available and sync will retry.";
  }
  return "Atlas synchronization is unavailable; local MongoDB remains available and sync will retry.";
}

async function insertTombstone(model, tombstone) {
  const now = new Date();
  await model.collection.updateOne(
    {
      ownerId: tombstone.ownerId,
      model: tombstone.model,
      documentId: tombstone.documentId
    },
    {
      $setOnInsert: {
        ownerId: tombstone.ownerId,
        model: tombstone.model,
        documentId: tombstone.documentId,
        createdAt: tombstone.createdAt || now,
        updatedAt: tombstone.updatedAt || now
      }
    },
    { upsert: true }
  );
}

function createAtlasSyncService({
  uri = env.mongodbAtlasUri,
  connectionTimeoutMs = 3000,
  syncIntervalMs = SYNC_INTERVAL_MS,
  uploadDirectory = path.join(__dirname, "..", "uploads", "resumes")
} = {}) {
  let atlasConnection;
  let connectionPromise;
  let timer;
  let started = false;
  let stopped = false;
  let failures = 0;
  let connectionFailure;
  const activeImports = new Map();

  async function getConnection() {
    if (!uri) return null;
    if (atlasConnection?.readyState === 1) return atlasConnection;
    if (connectionPromise) return connectionPromise;

    connectionPromise = (async () => {
      let candidate;
      try {
        connectionFailure = null;
        candidate = mongoose.createConnection(uri, {
          serverSelectionTimeoutMS: connectionTimeoutMs,
          connectTimeoutMS: connectionTimeoutMs
        });
        candidate.on("error", (error) => {
          connectionFailure = error;
        });
        await candidate.asPromise();
        atlasConnection = candidate;
        return candidate;
      } catch (error) {
        logger.warn(atlasFailureMessage(error || connectionFailure));
        if (candidate) await candidate.close().catch(() => {});
        return null;
      } finally {
        connectionPromise = null;
      }
    })();
    return connectionPromise;
  }

  function modelFor(connection, localModel) {
    return connection.models[localModel.modelName]
      || connection.model(localModel.modelName, localModel.schema, localModel.collection.name);
  }

  function modelByName(modelName) {
    if (modelName === "User") return User;
    if (modelName === "SyncTombstone") return SyncTombstone;
    return localModels.find((model) => model.modelName === modelName);
  }

  function atlasTombstones(connection) {
    return modelFor(connection, SyncTombstone);
  }

  async function getTombstoneSet(connection, ownerId) {
    const records = await atlasTombstones(connection).find({ ownerId }).select("model documentId").lean();
    return new Set(records.map((record) => tombstoneKey(record.model, record.documentId)));
  }

  async function localDocumentStillExists(tombstone) {
    const model = modelByName(tombstone.model);
    if (!model) return false;
    if (tombstone.model === "User") {
      return Boolean(await User.exists({ _id: tombstone.documentId }));
    }
    if (tombstone.model === "SyncTombstone") return true;
    const definition = syncedModels.find((item) => item.model.modelName === tombstone.model);
    if (!definition?.ownerField) return false;
    return Boolean(await model.exists({
      _id: tombstone.documentId,
      [definition.ownerField]: tombstone.ownerId
    }));
  }

  async function pushTombstones(connection, records) {
    const remoteTombstones = atlasTombstones(connection);
    for (const tombstone of records) {
      if (await localDocumentStillExists(tombstone)) continue;
      await insertTombstone(remoteTombstones, tombstone);
    }
  }

  function resumeBucket(connection) {
    return new GridFSBucket(connection.db, { bucketName: RESUME_BUCKET });
  }

  async function pushResumeFile(connection, resume, ownerId) {
    if (!resume.filePath) return true;
    try {
      await fsp.access(resume.filePath);
    } catch (error) {
      if (error.code === "ENOENT") return true;
      throw error;
    }

    const bucket = resumeBucket(connection);
    const existing = await bucket.find({ _id: resume._id }).next();
    if (existing) return existing.metadata?.ownerId === idString(ownerId);

    const chunksCollection = connection.db.collection(`${RESUME_BUCKET}.chunks`);
    await chunksCollection.deleteMany({ files_id: resume._id });
    try {
      await pipeline(
        fs.createReadStream(resume.filePath),
        bucket.openUploadStreamWithId(resume._id, path.basename(resume.storedName || resume.originalName), {
          metadata: { ownerId: idString(ownerId), resumeId: idString(resume._id) }
        })
      );
      return true;
    } catch (error) {
      await chunksCollection.deleteMany({ files_id: resume._id }).catch(() => {});
      throw error;
    }
  }

  async function importResumeFile(connection, resume, ownerId) {
    const safeName = path.basename(resume.storedName || resume.originalName || "resume.pdf")
      .replace(/[^a-zA-Z0-9._-]/gu, "_");
    const filePath = path.join(uploadDirectory, `${idString(ownerId)}-${idString(resume._id)}-${safeName}`);
    const temporaryPath = `${filePath}.partial`;
    await fsp.mkdir(uploadDirectory, { recursive: true });

    try {
      await fsp.access(filePath);
      return filePath;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    const bucket = resumeBucket(connection);
    const remoteFile = await bucket.find({ _id: resume._id }).next();
    if (!remoteFile || remoteFile.metadata?.ownerId !== idString(ownerId)) return filePath;

    try {
      await fsp.unlink(temporaryPath).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      await pipeline(
        bucket.openDownloadStream(resume._id),
        fs.createWriteStream(temporaryPath, { flags: "wx" })
      );
      await fsp.rename(temporaryPath, filePath);
    } catch (error) {
      await fsp.unlink(temporaryPath).catch(() => {});
      if (error.code !== "EEXIST") throw error;
    }
    return filePath;
  }

  async function replaceOwnedDocument(connection, localModel, ownerField, document, ownerId) {
    const remoteModel = modelFor(connection, localModel);
    const existing = await remoteModel.findById(document._id)
      .select(ownerField || "email")
      .lean();
    if (existing && ownerField && !isOwnedBy(existing[ownerField], ownerId)) return false;
    if (existing && localModel.modelName === "User" && existing.email !== document.email) return false;
    if (localModel.modelName === "User") {
      const emailOwner = await remoteModel.findOne({ email: document.email }).select("_id").lean();
      if (emailOwner && !isOwnedBy(emailOwner._id, document._id)) return false;
    }
    await remoteModel.replaceOne({ _id: document._id }, document, { upsert: true, runValidators: true });
    return true;
  }

  async function syncUser(connection, user) {
    const remoteTombstoneSet = await getTombstoneSet(connection, user._id);
    const userTombstone = tombstoneKey("User", user._id);
    if (remoteTombstoneSet.has(userTombstone)) return;

    const synced = await replaceOwnedDocument(connection, User, null, user, user._id);
    if (!synced) return;

    for (const { model, ownerField } of syncedModels.slice(1)) {
      const localRows = await model.find({ [ownerField]: user._id })
        .select(model.modelName === "Resume" ? "+extractedText" : "")
        .lean();
      const remoteModel = modelFor(connection, model);
      for (const document of localRows) {
        if (!isOwnedBy(document[ownerField], user._id)) continue;
        if (remoteTombstoneSet.has(tombstoneKey(model.modelName, document._id))) continue;
        if (model.modelName === "Resume" && !(await pushResumeFile(connection, document, user._id))) continue;
        const existing = await remoteModel.findById(document._id).select(ownerField).lean();
        if (existing && !isOwnedBy(existing[ownerField], user._id)) continue;
        await remoteModel.replaceOne({ _id: document._id }, document, {
          upsert: true,
          runValidators: true
        });
      }
    }
  }

  async function syncOnce() {
    const connection = await getConnection();
    if (!connection) return { connected: false, syncedUsers: 0 };

    const tombstones = await SyncTombstone.find().lean();
    await pushTombstones(connection, tombstones);
    const users = await User.find({})
      .select("+passwordHash +tokenVersion")
      .lean();
    let syncedUsers = 0;
    for (const user of users) {
      await syncUser(connection, user);
      syncedUsers += 1;
    }
    return { connected: true, syncedUsers };
  }

  async function findAtlasAccount(email) {
    const connection = await getConnection();
    if (!connection) return null;
    try {
      const remoteUser = await modelFor(connection, User)
        .findOne({ email: email.toLowerCase().trim() })
        .select("+passwordHash +tokenVersion")
        .lean();
      if (!remoteUser) return null;
      const deleted = await atlasTombstones(connection).exists({
        ownerId: remoteUser._id,
        model: "User",
        documentId: idString(remoteUser._id)
      });
      return deleted ? null : remoteUser;
    } catch {
      logger.warn("Atlas account lookup failed; local login remains available.");
      return null;
    }
  }

  async function importAtlasAccountData(email, password) {
    const remoteUser = await findAtlasAccount(email);
    if (!remoteUser) return null;
    try {
      if (!(await bcrypt.compare(password, remoteUser.passwordHash))) return null;
    } catch {
      return null;
    }
    const connection = await getConnection();
    if (!connection) return null;

    const localByEmail = await User.findOne({ email: remoteUser.email }).select("+passwordHash");
    if (localByEmail) return null;
    const localById = await User.findById(remoteUser._id).select("+passwordHash");
    if (localById && localById.email !== remoteUser.email) return null;

    let remoteTombstones;
    try {
      remoteTombstones = await atlasTombstones(connection)
        .find({ ownerId: remoteUser._id }).lean();
    } catch {
      logger.warn("Atlas account import could not be completed; local data remains unchanged.");
      return null;
    }
    const deletedSet = new Set(remoteTombstones.map((item) => tombstoneKey(item.model, item.documentId)));
    const existingLocalTombstones = await SyncTombstone.find({ ownerId: remoteUser._id }).lean();
    for (const tombstone of remoteTombstones) {
      await insertTombstone(SyncTombstone, tombstone);
    }
    for (const tombstone of existingLocalTombstones) {
      deletedSet.add(tombstoneKey(tombstone.model, tombstone.documentId));
    }

    for (const { model, ownerField } of syncedModels.slice(1)) {
      const remoteModel = modelFor(connection, model);
      const query = remoteModel.find({ [ownerField]: remoteUser._id });
      if (model.modelName === "Resume") query.select("+extractedText");
      let remoteRows;
      try {
        remoteRows = await query.lean();
      } catch {
        logger.warn("Atlas account import could not be completed; local data remains unchanged.");
        return null;
      }
      for (const document of remoteRows) {
        if (!isOwnedBy(document[ownerField], remoteUser._id)) continue;
        if (deletedSet.has(tombstoneKey(model.modelName, document._id))) continue;
        const existing = await model.findById(document._id).lean();
        if (existing) {
          if (!isOwnedBy(existing[ownerField], remoteUser._id)) continue;
          continue;
        }
        if (model.modelName === "Resume") {
          try {
            document.filePath = await importResumeFile(connection, document, remoteUser._id);
          } catch {
            logger.warn("Atlas resume import could not be completed; local data remains unchanged.");
            return null;
          }
        }
        await model.create(document);
      }
    }

    if (!localById) await User.create(remoteUser);
    return User.findById(remoteUser._id).select("+passwordHash");
  }

  async function importAtlasAccount(email, password) {
    const key = email.toLowerCase().trim();
    if (activeImports.has(key)) return activeImports.get(key);
    const importPromise = importAtlasAccountData(key, password);
    activeImports.set(key, importPromise);
    try {
      return await importPromise;
    } finally {
      activeImports.delete(key);
    }
  }

  async function disconnect() {
    const connection = atlasConnection;
    atlasConnection = null;
    if (connection && connection.readyState !== 0) await connection.close().catch(() => {});
  }

  function start() {
    if (!uri || started) return;
    started = true;
    stopped = false;

    async function run() {
      if (stopped) return;
      let delay = syncIntervalMs;
      try {
        const result = await syncOnce();
        if (result.connected) failures = 0;
        else failures += 1;
      } catch (error) {
        failures += 1;
        logger.warn(atlasFailureMessage(error));
        delay = Math.min(syncIntervalMs * (2 ** Math.min(failures - 1, 5)), MAX_RETRY_INTERVAL_MS);
        await disconnect();
      }
      if (failures > 0) {
        delay = Math.min(syncIntervalMs * (2 ** Math.min(failures - 1, 5)), MAX_RETRY_INTERVAL_MS);
      }
      if (!stopped) {
        timer = setTimeout(run, delay);
        timer.unref();
      }
    }

    void run();
  }

  async function stop() {
    stopped = true;
    started = false;
    if (timer) clearTimeout(timer);
    timer = null;
    await disconnect();
  }

  return {
    findAtlasAccount,
    importAtlasAccount,
    start,
    stop,
    syncOnce
  };
}

const atlasSyncService = createAtlasSyncService();

module.exports = { ...atlasSyncService, createAtlasSyncService };
