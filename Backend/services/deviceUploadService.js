const fs = require("fs");
const env = require("../config/env");
const ApiError = require("../utils/ApiError");
const DeviceUpload = require("../models/DeviceUpload");
const { createCloudinaryStorage } = require("./cloudinaryStorage");

const KINDS = {
  "offline-coach-pdf": { resourceType: "raw", extension: "pdf", mimeTypes: ["application/pdf"], signature: "%PDF-" },
  "interview-audio": { resourceType: "video", extension: "", mimeTypes: ["audio/wav", "audio/x-wav", "audio/wave"], signature: "RIFF" }
};

let storage = createCloudinaryStorage(env.cloudinary);

function setCloudStorageForTests(replacement) {
  storage = replacement || createCloudinaryStorage(env.cloudinary);
}

function kindConfig(kind) {
  const config = KINDS[kind];
  if (!config) throw new ApiError(400, "Unsupported upload kind");
  return config;
}

function removeTemporary(file) {
  if (file?.path) fs.unlink(file.path, () => {});
}

function hasSignature(filePath, signature) {
  const descriptor = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(signature.length);
    fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    return buffer.toString("ascii") === signature;
  } finally {
    fs.closeSync(descriptor);
  }
}

async function upload(user, { kind, assetId, name }, file) {
  try {
    const config = kindConfig(kind);
    if (!file) throw new ApiError(400, "A file is required");
    if (typeof assetId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(assetId)) {
      throw new ApiError(400, "A valid assetId is required");
    }
    if (!config.mimeTypes.includes(file.mimetype) || !hasSignature(file.path, config.signature)) {
      throw new ApiError(415, "Unsupported file");
    }

    // Uploads are retried by the phone until confirmed, so a repeat of the same asset is a success.
    const existing = await DeviceUpload.findOne({ user: user._id, kind, assetId });
    if (existing) return { upload: existing.toJSON(), publicId: existing.publicId, duplicate: true };

    if (!storage.configured) throw new ApiError(503, "Cloud file storage is not configured");
    let result;
    try {
      result = await storage.uploadFile(file.path, {
        ownerId: user.id,
        assetId,
        kind,
        resourceType: config.resourceType,
        extension: config.extension
      });
    } catch {
      throw new ApiError(502, "Cloud file storage is unavailable; the app will retry");
    }

    try {
      const record = await DeviceUpload.create({
        user: user._id,
        kind,
        assetId,
        name: String(name || "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180),
        mimeType: file.mimetype,
        sizeBytes: file.size,
        publicId: result.publicId,
        resourceType: result.resourceType
      });
      return { upload: record.toJSON(), publicId: record.publicId, duplicate: false };
    } catch (error) {
      if (error?.code === 11000) {
        const record = await DeviceUpload.findOne({ user: user._id, kind, assetId });
        return { upload: record.toJSON(), publicId: record.publicId, duplicate: true };
      }
      throw error;
    }
  } finally {
    removeTemporary(file);
  }
}

async function list(user) {
  const items = await DeviceUpload.find({ user: user._id }).sort({ createdAt: -1 }).limit(500);
  return items.map((item) => item.toJSON());
}

async function remove(user, kind, assetId) {
  kindConfig(kind);
  const record = await DeviceUpload.findOne({ user: user._id, kind, assetId });
  if (!record) throw new ApiError(404, "Upload not found");
  if (storage.configured) {
    try {
      await storage.deleteFile({ publicId: record.publicId, resourceType: record.resourceType });
    } catch {
      throw new ApiError(502, "Cloud file storage is unavailable; the app will retry");
    }
  }
  await record.deleteOne();
  return { id: record.id };
}

module.exports = { upload, list, remove, setCloudStorageForTests, KINDS };
