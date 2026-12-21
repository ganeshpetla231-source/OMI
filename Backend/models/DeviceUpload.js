const mongoose = require("mongoose");

// A file the OMI Android app recorded or received offline and backed up once the phone was online.
const deviceUploadSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    kind: { type: String, enum: ["offline-coach-pdf", "interview-audio"], required: true },
    assetId: { type: String, required: true, match: /^[A-Za-z0-9_-]{1,80}$/ },
    name: { type: String, default: "", maxlength: 180 },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true, min: 0 },
    publicId: { type: String, required: true },
    resourceType: { type: String, enum: ["raw", "video"], required: true }
  },
  { timestamps: true }
);

deviceUploadSchema.index({ user: 1, kind: 1, assetId: 1 }, { unique: true });

deviceUploadSchema.set("toJSON", {
  transform(_document, returned) {
    returned.id = returned._id.toString();
    delete returned._id;
    delete returned.__v;
    return returned;
  }
});

module.exports = mongoose.model("DeviceUpload", deviceUploadSchema);
