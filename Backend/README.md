# OMI Backend

## Prerequisites

- Node.js 20 LTS or newer
- MongoDB Community Server for local/offline use, or MongoDB Atlas
- npm

## Setup

1. `cd Backend`
2. Copy `.env.example` to `.env`.
3. Set `PORT`, `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `CLIENT_URLS`, and `MAX_FILE_SIZE_MB`. The example allows the Vite origins `http://localhost:5173` and `http://localhost:5174`.
4. `npm install`
5. `npm run seed`
6. `npm run dev`

For local/offline use: `MONGODB_URI=mongodb://127.0.0.1:27017/omi`.
For Atlas: use an Atlas connection string and keep credentials only in `.env`.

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

For a frontend running on another laptop on the same Wi-Fi, set its `VITE_API_URL` to `http://<backend-laptop-LAN-IP>:<PORT>/api`. Add the frontend's exact browser origin to `CLIENT_URLS` if it is not one of the localhost Vite origins. The API binds to `0.0.0.0`; restrict any Windows firewall rule to the Private profile and local subnet.
