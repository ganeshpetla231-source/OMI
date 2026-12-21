# OMI Backend

## Prerequisites

- Node.js 20 LTS or newer
- MongoDB Community Server for local/offline use
- Optional MongoDB Atlas account for background sync
- npm

## Setup

1. `cd Backend`
2. Copy `.env.example` to `.env`.
3. Set `PORT`, `HOST`, `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `CLIENT_URLS`, and `MAX_FILE_SIZE_MB`. `HOST` defaults to `127.0.0.1`; `MONGODB_URI` must point to a loopback MongoDB server. Optionally set `MONGODB_ATLAS_URI` for background synchronization; it is not required for startup or local use. The example allows the Vite origins `http://localhost:5173` and `http://localhost:5174`.
4. `npm install`
5. `npm run seed`
6. `npm run dev`

`MONGODB_URI=mongodb://127.0.0.1:27017/omi` is the primary database for all normal reads and writes. Keep `MONGODB_ATLAS_URI` optional and put its credentials only in the ignored `.env` file. When configured, Atlas sync runs in the background and retries after connection failures. Local data is authoritative; matching Atlas records are updated from local data. Explicit deletions are retained as sync tombstones so deleted records are not imported again.

For a hosted deployment, set `MONGODB_URI` to the hosted MongoDB connection string and explicitly set `MONGODB_ALLOW_REMOTE=true`. Remote MongoDB is rejected by default so local/offline setups continue to use loopback MongoDB.

The repository-root `render.yaml` defines the Render API and static frontend. It expects a MongoDB Atlas URI and Cloudinary credentials during Blueprint setup; the first successful API deploy seeds the question bank and creates an admin if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are provided. The service names set the expected frontend and API URLs to `omi-frontend.onrender.com` and `omi-api.onrender.com`.

Cloudinary is an optional private backup for uploaded resume files. Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in the ignored `Backend/.env`; leaving them blank does not affect local uploads or offline startup. Uploads are stored locally first, then backed up in the background as authenticated assets. Failed backups retry, and deleting a resume queues its Cloudinary copy for deletion.

## Scripts

- `npm run dev` - start with nodemon
- `npm start` - start normally
- `npm test` - run Jest tests
- `npm run test:coverage` - run tests with coverage
- `npm run e2e` - run the clean-database end-to-end QA flow
- `npm run seed` - seed categories, roles, skills, questions, and admin
- `npm run seed:questions` - seed categories, roles, skills, and questions without creating an admin account; safe to rerun

## Folder structure

- `config` environment and database configuration
- `controllers` HTTP adapters
- `middleware` auth, validation, upload, sanitization, and error handling
- `models` Mongoose schemas
- `routes` Express route definitions
- `services` business logic and aggregations
- `tests` Jest/Supertest suites
- `docs` API, schema, architecture, and Postman artifacts

See [`../API_CONTRACT.md`](../API_CONTRACT.md), `docs/DATABASE_SCHEMA.md`, and `docs/PROJECT_ARCHITECTURE.md`.

LAN access is opt-in: set `HOST=0.0.0.0` and `ALLOW_LAN_ACCESS=true` only when intentionally sharing the API on a trusted network. For a frontend running on another laptop, set its `VITE_API_URL` to the backend LAN address and add its exact origin to `CLIENT_URLS`.
