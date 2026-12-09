const mongoose = require("mongoose");

const syncTombstoneSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    model: { type: String, required: true },
    documentId: { type: String, required: true }
  },
  { timestamps: true }
);

syncTombstoneSchema.index({ ownerId: 1, model: 1, documentId: 1 }, { unique: true });

module.exports = mongoose.model("SyncTombstone", syncTombstoneSchema);
