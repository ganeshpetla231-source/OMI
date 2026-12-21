// A stand-in for the OMI cloud used by the device test: the real OMI backend (Backend/) on an in-memory
// MongoDB, with Cloudinary replaced by a folder so uploaded PDFs/recordings can be inspected.
// Usage: node scripts/test-cloud-server.cjs [port]   (prints "TEST CLOUD READY" when listening)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const backend = path.resolve(__dirname, '..', '..', 'Backend');
const port = Number(process.argv[2] || 5055);
const uploadDir = path.join(os.tmpdir(), 'omi-test-cloud-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

Object.assign(process.env, {
  NODE_ENV: 'development',
  PORT: String(port),
  HOST: '127.0.0.1',
  JWT_SECRET: 'omi-device-test-secret',
  CLIENT_URLS: process.env.OMI_TEST_ORIGINS || 'https://localhost',
  MONGODB_ATLAS_URI: '',
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
  ADMIN_EMAIL: '',
  ADMIN_PASSWORD: '',
});

(async () => {
  const { MongoMemoryServer } = require(path.join(backend, 'node_modules', 'mongodb-memory-server'));
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120_000 } });
  process.env.MONGODB_URI = mongo.getUri('omi-device-test');
  const mongoose = require(path.join(backend, 'node_modules', 'mongoose'));
  await mongoose.connect(process.env.MONGODB_URI);
  const deviceUploads = require(path.join(backend, 'services', 'deviceUploadService'));
  deviceUploads.setCloudStorageForTests({
    configured: true,
    async uploadFile(filePath, { kind, assetId, resourceType, extension }) {
      const name = `${kind}-${assetId}${extension ? `.${extension}` : ''}`;
      fs.copyFileSync(filePath, path.join(uploadDir, name));
      return { publicId: `omi/${kind}/test/${assetId}`, resourceType };
    },
    async deleteFile({ publicId }) {
      for (const file of fs.readdirSync(uploadDir)) if (publicId.endsWith(file.split('-').slice(1).join('-').replace(/\.pdf$/u, ''))) fs.rmSync(path.join(uploadDir, file));
    },
  });
  const app = require(path.join(backend, 'app'));
  app.listen(port, '127.0.0.1', () => {
    console.log(`TEST CLOUD READY http://127.0.0.1:${port}/api uploads=${uploadDir}`);
  });
  const stop = async () => {
    await mongoose.disconnect();
    await mongo.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
