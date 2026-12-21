// Tests never touch the real cloud: each suite uses its own in-memory MongoDB, and Cloudinary is off.
process.env.CLOUDINARY_CLOUD_NAME = "";
process.env.CLOUDINARY_API_KEY = "";
process.env.CLOUDINARY_API_SECRET = "";
