# OMI offline audit and verification checklist

## Verified topology

- Main OMI UI: `http://127.0.0.1:5173`; the expected coach route is `/interview/offline-coach`. `/interview/offline` remains an alias.
- Main OMI API: `http://127.0.0.1:5000/api`, local MongoDB at `127.0.0.1:27017`.
- PDF interview coach API/UI: `http://127.0.0.1:4174`; local Ollama at `127.0.0.1:11434`.
- Configured local models: `qwen3:4b` and `nomic-embed-text`. Both were present in `ollama list`; `/api/health` on port 4174 reported them available.
- Local Whisper.cpp, Piper, English/Telugu OCR assets and the local MongoDB service are installed. Their real voice/hardware behavior still needs the manual checks below.

## Online dependency audit

| Area | Finding | Runtime disposition |
|---|---|---|
| CDNs, hosted JavaScript/CSS, Google Fonts, remote images | No runtime references found in application source. UI libraries and Lucide icons are installed in the project; fonts use local/system fallbacks. | Local/bundled |
| PDF viewer and OCR worker | `pdfjs-dist`, PDF worker and Tesseract workers/WASM/language data are served from local assets. | Local/bundled |
| AI and embeddings | Ollama URLs are restricted to loopback in both backends; configured models are local. | Local only; unavailable models produce errors, not cloud fallbacks |
| Main database and auth | MongoDB is configured on loopback; accounts/password auth and JWTs are local. There is no email, OTP, social-login or hosted-auth integration. Guest data uses browser IndexedDB. | Local only |
| Coach persistence and file storage | Coach documents, page chunks and interview sessions are stored under `project/data`; uploaded PDFs are processed locally and removed after processing. | Local only |
| Speech input/output | MediaRecorder captures microphone audio; Whisper.cpp transcribes locally. Piper produces local WAV audio. No Web Speech recognition or hosted TTS is used. | Local only; microphone permission/device is user-controlled |
| Analytics/telemetry | No analytics SDK, telemetry endpoint or cloud logging integration found in application source. | None found |
| Setup-time downloads | `project/.env` names GitHub Releases (Whisper binary), Hugging Face (Whisper/Piper models), GitHub raw (Telugu OCR data), PyPI (Piper package), npm (dependencies), and Ollama model pulls. These are setup-only sources; runtime does not download them. | Internet needed for first-time setup only |
| Optional training material | `project/README.md` documents a separate Colab/Google Drive training workflow and dataset downloads. It is not part of the interview app or runtime. | Optional cloud workflow, not an app feature |
| Test network policy | Node backend test runs preload `scripts/offlineNetworkGuard.cjs` to block and log non-loopback fetch, HTTP(S), socket and DNS requests. The Playwright suite intercepts all browser requests and aborts/fails non-loopback requests. | Enforced in tests |

## Frontend routes, roles and visible actions

Roles: **Public** means signed-out visitor; **Guest** means local guest profile; **User** means locally authenticated account; **Admin** means account with the admin role. Guest/User pages are available to both where noted. Route guards are in `Frontend/src/routes/AppRoutes.jsx`.

| Route | Access | Page actions / controls |
|---|---|---|
| Shared app shell | Public, Guest, User, Admin | Main navigation/home links; sign-in/register links; theme toggle; open/close mobile navigation; open user menu; profile/settings links; change-password dialog; sign out; admin dashboard/question links; dismiss guest notice/create account; retry/sync queued offline changes; refresh for a PWA update. |
| `/` | Public, Guest, User | Browse landing content; create account/sign in; enter guest mode. Signed-in/guest users see the dashboard. |
| `/login` | Public | Submit sign-in; continue as guest; open registration; show/hide password. |
| `/register` | Public | Submit local account registration; show/hide password; return to sign in. |
| `/403` | Public | Return to a permitted page. |
| `/dashboard` | Guest, User | Review stats/activity/recommendations; start an interview; open reports and practice. |
| `/practice` | Guest, User | Choose text/voice mode; start a drill; retry a failed drill; submit/retry answers using the normal interview flow. |
| `/questions` | Public, Guest, User | Search/filter/sort question bank; change page; inspect a question; practice selected filters; load another random question; start/retry practice. |
| `/notes` | Guest, User | Create/save/cancel, view/close, edit, delete/cancel/confirm notes; generate questions; practice generated questions; retry load/error states. |
| `/resume` | Guest, User | Choose/upload a resume; open an extracted resume; delete/cancel/confirm; generate questions; practice generated questions; retry load/error states. |
| `/interview/setup` | Guest, User | Select role/category, difficulty, style, text/voice mode and source (bank/notes/resume); go back/next; retry option loading; create session. |
| `/interview/offline-coach` | Guest, User | Open the local PDF coach iframe; return to interview setup. |
| `/interview/offline` | Guest, User | Backward-compatible alias for the offline coach. |
| `/interview/:id/check` | Guest, User | Test microphone and speaker; stop microphone; edit setup; begin interview. |
| `/interview/:id` | Guest, User | Begin/resume/pause/finish; show hint; record/retry answer; play question; open microphone help; move backward/skip/submit; confirm/cancel finish; stay/leave. |
| `/reports` | Guest, User | Browse/open report history; export CSV; select two reports to compare; change pages; start an interview; delete/cancel/confirm a report. |
| `/reports/progress` | Guest, User | Filter/report progress period; export CSV; open report details. |
| `/reports/compare` | Guest, User | Choose and compare reports; return to history. |
| `/reports/:id` | Guest, User | View report; download PDF; retry/submit an answer; cancel retry; navigate to related reports/practice. |
| `/profile` | Guest, User | Edit profile; add suggested/custom skills; remove skills; save; keep editing or leave without saving. |
| `/settings` | Guest, User | Change theme/language/category/interview preferences; save general/preferences; toggle auto-sync; sync now/retry; download question cache; clear cache/cancel; change password; sign out; export data; delete local data or account with cancel/confirm. |
| `/admin` | Admin | Review usage/dashboard statistics and question categories. |
| `/admin/questions` | Admin | Search/filter/page questions; create/edit/duplicate/delete; import/export JSON; save/cancel forms; cancel/confirm/close dialogs. |
| `*` | Public | Read not-found page and navigate back/home. |

The embedded coach controls (available at both coach routes) are: choose/drop a PDF; ask a question; choose the source PDF; start an interview; record/pause/resume/stop voice clips; play the current question; submit or resume a saved answer; pause/save; skip/resume a skipped question; end the session; open a recent session; start a new interview.

## Main API endpoints and role coverage

All paths below are under `/api`. “Public” endpoints require no account; “User” requires a locally authenticated account; “Admin” requires the admin role. Existing Jest suites exercise these routes; the network-guard tests confirm external requests are blocked.

| Endpoint(s) | Access | Purpose |
|---|---|---|
| `GET /health`, `GET /health/database` | Public | Service/database health. |
| `POST /auth/register`, `POST /auth/login` | Public | Local account registration and login. |
| `POST /auth/logout`, `GET /auth/me`, `PUT /auth/change-password` | User | Local session/profile authentication. |
| `GET/PUT/DELETE /profile`; `GET/PUT /profile/preferences`; `GET/PUT /settings`; `DELETE /settings/data` | User | Profile, preferences and local data controls. |
| `GET /questions`, `/questions/categories`, `/questions/roles`, `/questions/skills`, `/questions/random`, `/questions/:id` | Public | Local question bank and filters. |
| `POST /questions/generate` | User | Generate questions using local services. |
| `GET /admin/dashboard`; `POST /admin/questions`; `PUT /admin/questions/:id`; `DELETE /admin/questions/:id` | Admin | Admin dashboard and question management. |
| `POST /interviews`; `GET /interviews`, `/interviews/:id`; `PUT /interviews/:id`; `DELETE /interviews/:id` | User | Create, list, restore, autosave and delete interview sessions. |
| `POST /interviews/:id/start`, `/pause`, `/resume`, `/complete`, `/next-question` | User | Interview lifecycle and unlimited question generation. |
| `POST /answers`; `GET /answers/:id`; `POST /answers/:id/retry`; `GET /interviews/:interviewId/answers`; `POST /interviews/:id/answers`, `/evaluate` | User | Save/evaluate/retry/list answers. |
| `POST /notes`; `GET /notes`, `/notes/:id`; `PUT /notes/:id`; `DELETE /notes/:id` | User | Local notes and question generation source. |
| `POST /resumes`; `GET /resumes`, `/resumes/:id`; `DELETE /resumes/:id` | User | Local resume upload, list and removal. |
| `GET /dashboard`, `/dashboard/stats`, `/dashboard/activity`, `/dashboard/skills`, `/dashboard/recommendations`, `/dashboard/overview` | User | Dashboard views. |
| `GET /reports`, `/reports/progress`, `/reports/:id`, `/reports/:id/download` | User | Local report history, progress, detail and export. |

## Offline coach API endpoints

All are local at `127.0.0.1:4174`; this single-user local coach has no separate account roles.

| Endpoint | Purpose |
|---|---|
| `GET /api/health`, `GET /api/speech/health` | Local Ollama/model and local speech-asset readiness. |
| `GET /api/documents`, `POST /api/documents/upload`, `GET /api/documents/:id/processing` | Local PDF library, streamed upload/progress state and processing status. |
| `POST /api/documents` | Create page-aware local document content (test/support endpoint). |
| `POST /api/ask` | Stream locally generated, retrieval-grounded PDF answers and source pages. |
| `GET /api/interviews`, `POST /api/interviews`, `GET /api/interviews/:id` | Create/list/resume persistent unlimited sessions. |
| `POST /api/interviews/:id/answer`, `/skip`, `/end`; `GET /api/interviews/:id/report` | Save/evaluate answers, skip, end, and retrieve local reports. |
| `POST /api/speech/transcribe`, `POST /api/speech/synthesize` | Local Whisper.cpp transcription and Piper audio. |

## Test evidence and manual verification status

Do not treat an unexecuted row as passing. Latest run: `npm test` passed Backend (11 suites/73 tests), Frontend (53 files/171 tests), and the coach (54 tests); `npm run test:offline` passed 1 Playwright route/network test; both production builds succeeded. `project/tests/pdf-processing.test.js` generates a valid text PDF and a scanned-image PDF, tests incremental OCR/recovery, and streams a 500 MiB upload at the configured cap. `Backend/tests/interviews.test.js` exercises 30 distinct turns without a question cap. The checks below establish automated behavior and local inference, not physical hardware or a Wi-Fi-off state.

| Check | Automated proof | Status |
|---|---|---|
| Frontend routes and browser requests stay loopback-only | `npm run test:offline`: public/authenticated/guarded routes loaded; blocked-request and page-error lists were empty. One route smoke test passed; this did not click every page action. | PASS |
| Backend blocks/logs external fetch, HTTP, socket and DNS attempts | Latest `npm test`: Backend 11 suites/73 tests and coach 54 tests passed; both test environments logged deliberate blocked external fetch/HTTP/socket/DNS attempts and permitted loopback. | PASS |
| Real text PDF parsing and PDF retrieval/citations | `project/tests/pdf-processing.test.js`; separate live-Qwen run embedded a temporary real PDF and cited page 1. | PASS |
| Scanned PDF local OCR | Latest `npm test`: generated scanned-image PDF read with bundled local Tesseract. | PASS |
| 500 MB streamed upload and explicit oversized-file errors | Latest `npm test`: actual 500 MiB streamed to temp storage; progress/error UI helper and 413 behavior verified. | PASS |
| Unlimited 30-turn interview lifecycle and restart persistence | `npm test`: Backend 30-turn test and coach persistence/restart tests passed. 30-turn control-flow tests use deterministic Ollama mocks; a separate live-Qwen interview turn persisted and reported its measured latency. | PASS |
| Live local Qwen/Nomic inference and grounded PDF answer | Live temporary-PDF test completed with `qwen3:4b`, `nomic-embed-text`, streamed answer and page-1 citation. | PASS |
| Per-turn response-time measurement, persistence and report average | Live local interview turn measured 28,055 ms; stored turn and report matched. Unit tests verify the local embedding cache avoids repeated inference requests. | PASS |
| Local Whisper/Piper assets and actual speech processing | Assets present; live Piper synthesis and Whisper transcription completed on a generated WAV. | PASS |
| Main local auth/user/admin route and endpoint suites | Latest `npm test`: Backend 11 suites/73 tests; Frontend 53 files/171 tests. Auth, user resources, admin access controls and APIs passed. Both production builds also succeeded. | PASS |
| Microphone permission, physical microphone, speakers, Piper audible output and all visual controls | Manual steps below; no physical-device interaction performed. | NOT TESTED |
| Wi-Fi-off startup and actual offline check/report | Run `offline-check.ps1` after reboot with Wi-Fi off | NOT TESTED |

## Manual microphone, voice and UI checks

1. With Wi-Fi off, run `start.bat`, open `http://127.0.0.1:5173/interview/offline-coach`, and confirm the local model status.
2. Record a short answer; allow microphone access for the local site, pause/resume, transcribe, edit the transcript, and submit it.
3. Use **Hear question**; confirm sound comes from a locally installed voice. Test browser/system volume and the correct output device.
4. Upload a PDF, observe numeric upload progress and page-processing status, then ask a question and verify the cited PDF page.
5. Start an interview, pause/save, reload the page, resume the recent session, submit an answer, and end it to view the report.
6. In the main app, enter as guest and open dashboard, practice, question bank, notes, resume, setup, reports, profile, and settings. Confirm Admin routes deny guest access; sign in as a local admin to verify admin controls.
