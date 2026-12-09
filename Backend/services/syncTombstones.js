const SyncTombstone = require("../models/SyncTombstone");

async function recordDeletions(ownerId, modelName, documents) {
  const documentIds = [...new Set(documents
    .map((document) => String(document?._id || document))
    .filter(Boolean))];
  if (!documentIds.length) return;

  await SyncTombstone.bulkWrite(documentIds.map((documentId) => ({
    updateOne: {
      filter: { ownerId, model: modelName, documentId },
      update: { $setOnInsert: { ownerId, model: modelName, documentId } },
      upsert: true
    }
  })), { ordered: true });
}

module.exports = { recordDeletions };
