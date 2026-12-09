const mongoose = require("mongoose");

const cloudinaryDeletionSchema = new mongoose.Schema(
  {
    publicId: { type: String, required: true, unique: true },
    resourceType: { type: String, enum: ["raw", "video", "image"], required: true }
  },
  { timestamps: true }
);

module.exports = mongoose.model("CloudinaryDeletion", cloudinaryDeletionSchema);
