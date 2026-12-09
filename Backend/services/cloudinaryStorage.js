const { createHash } = require("crypto");

function isConfigured(config) {
  return Boolean(
    config?.cloudName
    && config?.apiKey
    && config?.apiSecret
    && ![config.cloudName, config.apiKey, config.apiSecret].some((value) => /^replace-/iu.test(value))
  );
}

function createCloudinaryStorage(config) {
  const configured = isConfigured(config);
  const cloudinary = configured ? require("cloudinary").v2 : null;
  if (configured) {
    cloudinary.config({
      cloud_name: config.cloudName,
      api_key: config.apiKey,
      api_secret: config.apiSecret,
      secure: true
    });
  }

  function ensureConfigured() {
    if (!configured) {
      const error = new Error("Cloudinary is not configured.");
      error.code = "CLOUDINARY_NOT_CONFIGURED";
      throw error;
    }
  }

  async function uploadFile(filePath, { ownerId, assetId, kind, resourceType, extension }) {
    ensureConfigured();
    const ownerHash = createHash("sha256").update(String(ownerId)).digest("hex").slice(0, 32);
    const safeAssetId = String(assetId).replace(/[^a-zA-Z0-9_-]/gu, "");
    if (!safeAssetId || !["raw", "video", "image"].includes(resourceType)) {
      throw new TypeError("Cloudinary asset metadata is invalid.");
    }
    const publicId = `omi/${kind}/${ownerHash}/${safeAssetId}${resourceType === "raw" && extension ? `.${extension}` : ""}`;
    const options = {
      public_id: publicId,
      resource_type: resourceType,
      type: "authenticated",
      overwrite: false,
      unique_filename: false,
      use_filename: false,
      tags: ["omi", kind],
      context: { owner_hash: ownerHash, local_id: safeAssetId, kind }
    };

    try {
      const result = await cloudinary.uploader.upload_large(filePath, options);
      return { publicId: result.public_id, resourceType };
    } catch (error) {
      if (error?.http_code === 409) {
        try {
          const existing = await cloudinary.api.resource(publicId, {
            resource_type: resourceType,
            type: "authenticated"
          });
          const context = existing.context?.custom || {};
          if (context.owner_hash === ownerHash && context.local_id === safeAssetId && context.kind === kind) {
            return { publicId: existing.public_id, resourceType };
          }
        } catch {
          // A failed lookup is handled as an upload failure and retried later.
        }
      }
      const failure = new Error("Cloudinary upload failed.");
      failure.code = "CLOUDINARY_UPLOAD_FAILED";
      throw failure;
    }
  }

  async function deleteFile({ publicId, resourceType }) {
    ensureConfigured();
    try {
      const result = await cloudinary.uploader.destroy(publicId, {
        resource_type: resourceType,
        type: "authenticated",
        invalidate: true
      });
      if (result.result !== "ok" && result.result !== "not found") {
        throw new Error("Cloudinary deletion did not complete.");
      }
    } catch {
      const failure = new Error("Cloudinary deletion failed.");
      failure.code = "CLOUDINARY_DELETE_FAILED";
      throw failure;
    }
  }

  return { configured, uploadFile, deleteFile };
}

module.exports = { createCloudinaryStorage };
