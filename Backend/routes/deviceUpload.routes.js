const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const env = require("../config/env");
const protect = require("../middleware/auth");
const asyncHandler = require("../utils/asyncHandler");
const { sendCreated, sendSuccess } = require("../utils/response");
const service = require("../services/deviceUploadService");

const temporaryDirectory = path.join(os.tmpdir(), "omi-device-uploads");
fs.mkdirSync(temporaryDirectory, { recursive: true });

const receive = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, temporaryDirectory),
    filename: (_req, _file, cb) => cb(null, crypto.randomBytes(16).toString("hex"))
  }),
  limits: { fileSize: Math.max(1, env.maxFileSizeMb) * 1024 * 1024, files: 1 }
}).single("file");

const router = express.Router();

router.post("/device-uploads", protect, receive, asyncHandler(async (req, res) => {
  const result = await service.upload(req.user, req.body || {}, req.file);
  return result.duplicate
    ? sendSuccess(res, 200, "Already backed up", result)
    : sendCreated(res, "Backed up", result);
}));

router.get("/device-uploads", protect, asyncHandler(async (req, res) => (
  sendSuccess(res, 200, "Device uploads retrieved", await service.list(req.user))
)));

router.delete("/device-uploads/:kind/:assetId", protect, asyncHandler(async (req, res) => (
  sendSuccess(res, 200, "Removed from cloud backup", await service.remove(req.user, req.params.kind, req.params.assetId))
)));

module.exports = router;
