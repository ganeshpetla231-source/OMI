jest.mock("cloudinary", () => ({
  v2: {
    config: jest.fn(),
    uploader: {
      upload_large: jest.fn(),
      destroy: jest.fn()
    },
    api: {
      resource: jest.fn()
    }
  }
}));

const cloudinary = require("cloudinary").v2;
const { createCloudinaryStorage } = require("../services/cloudinaryStorage");

describe("Cloudinary storage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("remains disabled without credentials", async () => {
    const storage = createCloudinaryStorage({});

    expect(storage.configured).toBe(false);
    await expect(storage.uploadFile("local.pdf", {
      ownerId: "owner-a",
      assetId: "asset-a",
      kind: "resume",
      resourceType: "raw",
      extension: "pdf"
    })).rejects.toMatchObject({ code: "CLOUDINARY_NOT_CONFIGURED" });
    expect(cloudinary.uploader.upload_large).not.toHaveBeenCalled();
  });

  test("stores files as authenticated assets without exposing owner IDs or URLs", async () => {
    cloudinary.uploader.upload_large.mockImplementation(async (_filePath, options) => ({
      public_id: options.public_id,
      secure_url: "https://example.invalid/private.pdf"
    }));
    const storage = createCloudinaryStorage({
      cloudName: "test-cloud",
      apiKey: "test-key",
      apiSecret: "test-secret"
    });

    const result = await storage.uploadFile("local.pdf", {
      ownerId: "private-owner",
      assetId: "asset-a",
      kind: "resume",
      resourceType: "raw",
      extension: "pdf"
    });
    const [filePath, options] = cloudinary.uploader.upload_large.mock.calls[0];

    expect(filePath).toBe("local.pdf");
    expect(options.type).toBe("authenticated");
    expect(options.overwrite).toBe(false);
    expect(options.public_id).not.toContain("private-owner");
    expect(options.context.local_id).toBe("asset-a");
    expect(result.publicId).toBe(options.public_id);
    expect(result.publicId).not.toContain("private-owner");
    expect(result.resourceType).toBe("raw");
    expect(result.secure_url).toBeUndefined();
  });

  test("recognizes an already-uploaded matching asset without overwriting it", async () => {
    cloudinary.uploader.upload_large.mockRejectedValue(Object.assign(new Error("conflict"), { http_code: 409 }));
    cloudinary.api.resource.mockImplementation(async (publicId) => ({
      public_id: publicId,
      context: { custom: cloudinary.uploader.upload_large.mock.calls[0][1].context }
    }));
    const storage = createCloudinaryStorage({
      cloudName: "test-cloud",
      apiKey: "test-key",
      apiSecret: "test-secret"
    });

    const result = await storage.uploadFile("local.pdf", {
      ownerId: "owner-a",
      assetId: "asset-a",
      kind: "resume",
      resourceType: "raw",
      extension: "pdf"
    });

    expect(cloudinary.uploader.upload_large).toHaveBeenCalledTimes(1);
    expect(cloudinary.api.resource).toHaveBeenCalledWith(
      result.publicId,
      { resource_type: "raw", type: "authenticated" }
    );
    expect(result.publicId).toBe(cloudinary.api.resource.mock.calls[0][0]);
  });
});
