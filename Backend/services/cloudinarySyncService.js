const fs = require("fs").promises;
const env = require("../config/env");
const Resume = require("../models/Resume");
const CloudinaryDeletion = require("../models/CloudinaryDeletion");
const logger = require("../utils/logger");
const { createCloudinaryStorage } = require("./cloudinaryStorage");

const cloudinaryStorage = createCloudinaryStorage(env.cloudinary);
const intervalMs = 30_000;
let interval;
let syncTask;
let lastWarningAt = 0;

function warnUnavailable() {
  if (Date.now() - lastWarningAt < intervalMs) return;
  lastWarningAt = Date.now();
  logger.warn("Cloudinary is unavailable; local files are safe and cloud backup will retry.");
}

function syncPending() {
  if (!cloudinaryStorage.configured) return Promise.resolve();
  if (syncTask) return syncTask;
  syncTask = (async () => {
    try {
      const deletions = await CloudinaryDeletion.find().sort({ createdAt: 1 }).limit(10);
      for (const deletion of deletions) {
        try {
          await cloudinaryStorage.deleteFile({
            publicId: deletion.publicId,
            resourceType: deletion.resourceType
          });
          await deletion.deleteOne();
        } catch {
          warnUnavailable();
        }
      }

      const resumes = await Resume.find({
        $or: [{ cloudinaryStatus: "pending" }, { cloudinaryStatus: { $exists: false } }]
      })
        .select("+cloudinaryPublicId +cloudinaryResourceType")
        .sort({ createdAt: 1 })
        .limit(10);
      for (const resume of resumes) {
        try {
          await fs.access(resume.filePath);
          const extension = resume.filePath.split(".").pop().toLowerCase();
          const result = await cloudinaryStorage.uploadFile(resume.filePath, {
            ownerId: resume.user,
            assetId: resume._id,
            kind: "resume",
            resourceType: "raw",
            extension
          });
          const resultUpdate = await Resume.updateOne(
            { _id: resume._id, user: resume.user },
            {
              $set: {
                cloudinaryStatus: "uploaded",
                cloudinaryPublicId: result.publicId,
                cloudinaryResourceType: result.resourceType
              }
            }
          );
          if (resultUpdate.matchedCount === 0) {
            await CloudinaryDeletion.updateOne(
              { publicId: result.publicId },
              { $setOnInsert: { publicId: result.publicId, resourceType: result.resourceType } },
              { upsert: true }
            );
            try {
              await cloudinaryStorage.deleteFile(result);
              await CloudinaryDeletion.deleteOne({ publicId: result.publicId });
            } catch {
              warnUnavailable();
            }
          }
        } catch {
          warnUnavailable();
        }
      }
    } catch (error) {
      logger.error("Cloudinary backup queue could not be processed", error);
    }
  })().finally(() => {
    syncTask = undefined;
  });
  return syncTask;
}

function start() {
  if (interval || !cloudinaryStorage.configured) return;
  void syncPending();
  interval = setInterval(syncPending, intervalMs);
  interval.unref();
}

async function stop() {
  if (interval) clearInterval(interval);
  interval = undefined;
  if (syncTask) await syncTask;
}

async function queueDeletion({ publicId, resourceType }) {
  if (!publicId || !resourceType) return;
  await CloudinaryDeletion.updateOne(
    { publicId },
    { $setOnInsert: { publicId, resourceType } },
    { upsert: true }
  );
  void syncPending();
}

module.exports = { start, stop, queueDeletion, syncPending };
