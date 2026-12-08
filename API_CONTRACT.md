# OMI API Contract

This document describes the routes currently implemented by `Backend`. The API prefix is `/api`; set `PORT` in `Backend/.env` (default `5000`). The server binds to `0.0.0.0` so another device on the LAN can reach it.

## Conventions

- Protected routes use `Authorization: Bearer <JWT>`. The API does not use cookie authentication.
- JSON success responses use `{ "success": true, "message": "...", "data": ... }`. Paginated responses also include `pagination: { page, limit, total, totalPages, hasNext, hasPrev }`.
- Errors use `{ "success": false, "message": "...", "errors": [...] }`.
- The default allowed browser origins are `http://localhost:5173` and `http://localhost:5174`. Configure additional comma-separated origins in `CLIENT_URLS`. For a frontend opened at a LAN hostname/IP, add that exact origin too.
- On the frontend laptop, `VITE_API_URL` must point to `http://<backend-laptop-LAN-IP>:<PORT>/api`; `localhost` there would point back to the frontend laptop.

## Health

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| GET | `/health` | None | `200`, `data: { status: "ok" \| "degraded", database: "connected" \| "disconnected", timestamp }` | Public |
| GET | `/health/database` | None | `200`, `data: { status: "ok", database: "connected" }`; `503` with the standard error envelope when disconnected | Public |

`/health` is a liveness response and remains `200` when MongoDB is disconnected; inspect `data.database` or use `/health/database` for database readiness.

## Authentication

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| POST | `/auth/register` | `{ name, email, password }` | `201`, `data: { user, token }` | Public |
| POST | `/auth/login` | `{ email, password }` | `200`, `data: { user, token }` | Public |
| POST | `/auth/logout` | None | `200`, `data: null`; increments the token version | Bearer |
| GET | `/auth/me` | None | `200`, `data: User` | Bearer |
| PUT | `/auth/change-password` | `{ currentPassword, newPassword }` | `200`, `data: { token }` | Bearer |

Registration names are 2–100 characters. Passwords must be at least 8 characters and contain a letter and a number. The server assigns the `student` role. Login returns a bearer token; the frontend stores and sends it in the `Authorization` header.

## Profile and settings

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| GET | `/profile` | None | `200`, `data: User` | Bearer |
| PUT | `/profile` | Partial `{ name, education, experience, jobRole, careerGoal, skills }` | `200`, `data: User` | Bearer |
| DELETE | `/profile` | `{ password }` | `200`, `data: deletion-counts` | Bearer |
| GET | `/profile/preferences` | None | `200`, `data: { language, theme, interviewMode, interviewStyle }` | Bearer |
| PUT | `/profile/preferences` | Partial `{ language, theme, interviewMode, interviewStyle }` | `200`, `data: preferences` | Bearer |
| GET | `/settings` | None | `200`, `data: Settings` (created with defaults if absent) | Bearer |
| PUT | `/settings` | Partial `{ language, theme, interviewPreferences, offline, notifications }` | `200`, `data: Settings` | Bearer |
| DELETE | `/settings/data` | `{ "confirm": "DELETE" }` | `200`, `data: deletion-counts` | Bearer |

Settings fields: `interviewPreferences.{mode,style}`, `offline.{autoSync,keepRecordings}`, and `notifications.{interviewReminders,progressUpdates,newResources}`.

## Questions

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| GET | `/questions` | Query: `page`, `limit`, `category`, `jobRole`, `skill`, `difficulty`, `language`, `search` | `200`, paginated `Question[]` (active questions only) | Public |
| GET | `/questions/categories` | None | `200`, `data: Category[]` with `questionCount` | Public |
| GET | `/questions/roles` | Optional query: `category` (currently ignored; see mismatches) | `200`, `data: JobRole[]` | Public |
| GET | `/questions/skills` | Optional query: `category`, `jobRole` (currently ignored; see mismatches) | `200`, `data: Skill[]` | Public |
| GET | `/questions/random` | Question filters plus `count` (default 5; clamped to 1–20) | `200`, `data: Question[]` | Public |
| POST | `/questions/generate` | `{ count, category?, difficulty?, language?, jobRole?, skill?, skills?, noteId?, resumeId? }` | `200`, `data: { questions: Question[], sources: counts }` | Bearer |
| GET | `/questions/:id` | None | `200`, `data: Question` | Public |

Question creation/update fields are `{ text, category, jobRole, skill?, difficulty, language, expectedAnswer, keywords, tags?, evaluationCriteria?, timeLimitSeconds }`. Seeded question responses also expose matching `question`/`text` and `role`/`jobRole` aliases, plus `sampleAnswer`, `keyPoints`, and `followUps` where available. `keywords` must contain 4–8 entries; `timeLimitSeconds` must be 30–3600. Categories are `hr`, `technical`, `general`, `communication`, and `coding`; languages are `en`, `te`, and `hi`.

## Admin questions

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| GET | `/admin/dashboard` | None | `200`, `data: { total, active, inactive, byCategory, byDifficulty }` | Admin |
| POST | `/admin/questions` | Full question body described above | `201`, `data: Question` | Admin |
| PUT | `/admin/questions/:id` | Full question body described above; all required fields are validated | `200`, `data: Question` | Admin |
| DELETE | `/admin/questions/:id` | None | `200`, `data: null`; question is archived if used by an interview, otherwise deleted | Admin |

## Interviews

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| POST | `/interviews` | `{ duration, questionCount, category, difficulty, language?, jobRole?, skill?, skills?, mode?, style?, noteId?, resumeId?, preferredQuestionId?, clientId? }` | `201`, `data: Interview`; `200` if the `clientId` already exists | Bearer |
| GET | `/interviews` | Query: `page`, `limit`, `status`, `category`, `language` | `200`, paginated `Interview[]` | Bearer |
| GET | `/interviews/:id` | None | `200`, `data: Interview` | Bearer |
| PUT | `/interviews/:id` | Optional `{ currentIndex, elapsedSeconds }` | `200`, `data: Interview` | Bearer |
| DELETE | `/interviews/:id` | None | `200`, `data: null` | Bearer |
| POST | `/interviews/:id/start` | None | `200`, `data: Interview` | Bearer |
| POST | `/interviews/:id/pause` | Optional `{ elapsedSeconds }` | `200`, `data: Interview` | Bearer |
| POST | `/interviews/:id/resume` | None | `200`, `data: Interview` | Bearer |
| POST | `/interviews/:id/complete` | Optional `{ clientEvaluation }` | `200`, `data: Interview` | Bearer |

`duration` is 5, 10, 15, or 30 minutes; `questionCount` is 1, 5, 10, or 15. The optional `preferredQuestionId` is a question-bank MongoDB ID; when it matches the other question filters, that question is included first. Omitting it preserves the existing question selection behavior. Modes are `text`, `voice`, `practice`, `mock`, or `assessment`; styles are `standard`, `rapid-fire`, `strict`, or `friendly`.

## Answers and evaluation

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| POST | `/answers` | `{ interviewId, questionId?, answerText?, status?, source?, timeTakenSeconds?, voiceMetrics? }` or `{ interviewId, answers: AnswerInput[] }` | `201`, `data: Answer` or `Answer[]` | Bearer |
| GET | `/answers/:id` | None | `200`, `data: Answer` | Bearer |
| POST | `/answers/:id/retry` | Optional `{ answerText, status, source, timeTakenSeconds, voiceMetrics }` | `200`, `data: { answer, previous }` | Bearer |
| GET | `/interviews/:interviewId/answers` | None | `200`, `data: Answer[]` | Bearer |
| POST | `/interviews/:id/answers` | Single answer fields or `{ answers: AnswerInput[] }`; interview ID is supplied by the URL | `201`, `data: Answer` or `Answer[]` | Bearer |
| POST | `/interviews/:id/evaluate` | None | `200`, `data: { interview, report: { interviewId, totalScore, contentScore, communicationScore, evaluationMethod, answerCount } }` | Bearer |

`AnswerInput` includes `questionId` and optional `answerText` (maximum 5,000 characters), `status` (`answered` or `skipped`), `source` (`text` or `voice`), `timeTakenSeconds`, and `voiceMetrics`.

## Notes and resumes

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| POST | `/notes` | `{ title, content, topic?, tags? }` | `201`, `data: Note` | Bearer |
| GET | `/notes` | Query: `page`, `limit`, `search`, `topic` | `200`, paginated `Note[]` | Bearer |
| GET | `/notes/:id` | None | `200`, `data: Note` | Bearer |
| PUT | `/notes/:id` | Partial `{ title, content, topic, tags }` | `200`, `data: Note` | Bearer |
| DELETE | `/notes/:id` | None | `200`, `data: null` | Bearer |
| POST | `/resumes` | Multipart form field `resume`; PDF/DOCX/DOC, subject to size limit | `201`, `data: Resume` | Bearer |
| GET | `/resumes` | Query: `page`, `limit` | `200`, paginated `Resume[]` | Bearer |
| GET | `/resumes/:id` | None | `200`, `data: Resume` | Bearer |
| DELETE | `/resumes/:id` | None | `200`, `data: null` | Bearer |

Resume responses omit the stored file path and extracted text.

## Dashboard and reports

| Method | URL | Request body / query | Response | Auth |
|---|---|---|---|---|
| GET | `/dashboard/stats` | None | `200`, `data: { completedInterviews, averageScore, answeredQuestions, reportsGenerated }` | Bearer |
| GET | `/dashboard` | None; compatibility alias for stats | Same as `/dashboard/stats` | Bearer |
| GET | `/dashboard/activity` | Optional query `limit` (default 5, max 20) | `200`, `data: Activity[]` | Bearer |
| GET | `/dashboard/skills` | None | `200`, `data: { strong, weak }` | Bearer |
| GET | `/dashboard/recommendations` | None | `200`, `data: Recommendation[]` | Bearer |
| GET | `/dashboard/overview` | None | `200`, `data: { stats, activity, skills, recommendations }` | Bearer |
| GET | `/reports` | Query: `page`, `limit` | `200`, paginated report summaries `{ id, interview, title, scores, createdAt, updatedAt }` | Bearer |
| GET | `/reports/progress` | Query `period=week\|month` (default `week`) | `200`, `data: { period, data: [{ period, averageScore, interviewCount }], improvement }` | Bearer |
| GET | `/reports/:id` | None | `200`, `data: Report` (includes `interview`, not `interviewId`) | Bearer |
| GET | `/reports/:id/download` | None | `200`, PDF stream (`application/pdf`) | Bearer |

## Frontend/backend mismatches found

These are comparisons of the current frontend request code with the backend route handlers; they are documented here rather than silently changing endpoint behavior:

1. Profile skill updates call `PUT /profile/skills`, which does not exist. The supported update is `PUT /profile` with `{ skills }`.
2. Answer detail requests use `GET /interviews/:interviewId/answers/:answerId`; the backend exposes `GET /answers/:id`.
3. Answer retry requests use `POST /interviews/:interviewId/answers/:answerId/retry`; the backend exposes `POST /answers/:id/retry`.
4. Resume upload sends multipart field `file`; the backend expects `resume`.
5. PDF download calls `/reports/:id/pdf`; the backend route is `/reports/:id/download`.
6. Report progress sends `period=weekly|monthly`; the backend only recognizes `week|month` (other values fall back to weekly).
7. Report list filters `category`, `from`, and `to` are sent by the frontend but are ignored by the backend; only pagination is applied.
8. The question service may send `isActive` or `includeInactive`, but `GET /questions` always returns active questions. `category` on `/questions/roles` and `category`/`jobRole` on `/questions/skills` are also ignored.
9. Report data uses `interview` for the interview ID, while frontend report deletion reads `interviewId`.
10. Admin question deletion returns `data: null`; the frontend deletion handler looks for flags or an item in `data` to determine whether to remove or archive its cached question.

There are no exact duplicate route/method pairs after router mount prefixes are applied. `/dashboard` in the admin router is `/api/admin/dashboard`, distinct from the analytics router's `/api/dashboard`.

## Error statuses

- `400`: invalid request or invalid interview state.
- `401`: missing, invalid, or expired bearer token.
- `403`: authenticated user lacks the admin role.
- `404`: route or owned resource not found.
- `409`: duplicate registration.
- `413`: upload exceeds the configured size.
- `415`: unsupported resume type or signature.
- `500`: unexpected server error.
