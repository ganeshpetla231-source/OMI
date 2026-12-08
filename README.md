# OMI

OMI is an offline-first mock interview practice application.

## Run the project

From the repository root:

```powershell
.\start.bat
```

This starts the MongoDB Windows service if needed, local Ollama, the OMI backend API on port `5000`, the frontend on port `5173`, and the local PDF interview coach on port `4174`, then opens OMI in Google Chrome when installed (otherwise the default browser). Chrome uses a dedicated OMI profile under `%LOCALAPPDATA%\OMI\ChromeProfile` with audio autoplay enabled, separate from your regular Chrome profile. If Windows requires administrator permission to start MongoDB, `npm run dev` requests it through the normal UAC prompt; you do not need to open PowerShell or type a separate service command. Approve the prompt to continue. You can also run `npm run dev` from the repository root.

The root `npm run dev` command checks that each configured Question Bank skill has bundled questions before starting. Run `npm run check:question-bank` to repeat that check on its own.

## Offline AI Interviewer

The shared **AI Interviewer** button is available throughout the guest and signed-in app, including Question Bank, Notes, Resume, Offline PDF Coach, Reports, Profile, and Settings. It streams replies from local Ollama and supports Interview, Teach/Class, Friendly conversation, topic questions, and doubt-clearing. You can switch modes or ask for a different topic at any time. Interview sessions, asked questions, scores, and feedback are stored in the browser's scoped IndexedDB and are also shown in Reports.

The configurable interviewer model is `INTERVIEWER_MODEL` (default `qwen3:4b`); the installed `omi-qwen3-interview-finetuned` model is recommended automatically when available, unless a browser-local Settings choice overrides it. `INTERVIEWER_FALLBACK_MODEL` defaults to `qwen2.5:3b`. OMI preloads the recommended model and indexes local question-bank embeddings at server startup (allowing up to 30 seconds for a cold model load), then tries the smaller fallback if a selected model is missing or takes longer than five seconds to produce its first token. The local `nomic-embed-text` model retrieves relevant question-bank material and selected local PDF excerpts. Microphone transcription uses the bundled Whisper runtime with the selected language and relevant programming terms as context; English speech output uses local Piper. Text chat remains available if a speech asset or microphone is unavailable.

To reduce local model prompt-evaluation time, chat requests include only the four latest conversation messages (up to 300 characters each) and six recent asked questions. In topic-question mode, answering the interviewer's pending question skips unnecessary question-bank retrieval. Warm, text-only requests have been measured below 15 seconds on the development machine; cold starts, PDF/video context, long code requests, and local hardware load can still increase response time.

Run the local readiness check from the repository root:

```powershell
npm run setup:offline
```

It reports Ollama availability, installed model names, dependencies, and speech assets. While internet is available, install any missing models once:

```powershell
ollama pull qwen3:4b
ollama pull qwen2.5:3b
ollama pull nomic-embed-text
```

Then run `npm run dev` as usual. Runtime inference and document retrieval use loopback services; they do not call paid or hosted AI APIs. To select a model, open **Settings → AI Interviewer model**. The app lists only models currently installed in local Ollama.

### Add a compatible trained model

Ollama accepts compatible GGUF models and, for supported base architectures, compatible GGUF adapters. Place a GGUF model in `project/`, create `project/Modelfile` such as:

```text
FROM ./omi-interviewer.gguf
PARAMETER num_ctx 4096
```

Then run:

```powershell
Set-Location project
ollama create omi-interviewer -f Modelfile
```

Set `INTERVIEWER_MODEL=omi-interviewer` in `project/.env`, restart OMI, and select the installed model in Settings. Adapter files must match their base model and architecture; follow the relevant Ollama Modelfile format for that adapter. The supplied `.safetensors` files are not directly loadable by Ollama as-is; they need a verified, architecture-compatible conversion to a supported format first. OMI's already-installed `omi-qwen3-interview-finetuned` model can be selected without that conversion.

If offline voice assets are missing, `npm run setup:offline` prints each expected local path. Set the corresponding `WHISPER_*` or `PIPER_*` path in `project/.env` when using alternate files. Prepare/download those assets while online, then rerun the check before disconnecting.

For the full route, button, API, role, and dependency audit, see [OFFLINE_CHECKLIST.md](./OFFLINE_CHECKLIST.md). After rebooting with Wi-Fi off, run `.\offline-check.ps1`; it writes `offline-report.txt`. Browser tests block all non-loopback requests with `npm run test:offline`.

Open `/interview/setup` in OMI and choose **Open offline coach**, or select **Offline PDF coach** from the app navigation. It embeds the local PDF coach inside the OMI interface; its PDF library and interview sessions remain stored locally under `project/data`, separate from OMI account data. Set `VITE_OFFLINE_COACH_URL` in `Frontend/.env` if the coach server uses a different local URL.

### Optional LAN access

The API binds to loopback by default. To intentionally share it, set `HOST=0.0.0.0` and `ALLOW_LAN_ACCESS=true` in `Backend/.env`, then set the frontend's `VITE_API_URL` to `http://<backend-laptop-LAN-IP>:5000/api` and add the exact frontend origin to `CLIENT_URLS`. Allow inbound TCP only on the Windows **Private** profile and trusted local subnet. Do not enable this for an offline single-laptop setup.

Students can organize study notes and use them to generate offline practice questions. Resume upload and server-side extraction are available to signed-in users through the local backend, including when the internet is unavailable.

The Profile and Settings pages support guest/offline persistence, interview defaults, app-wide English/Telugu/Hindi selection, data export, and confirmed data deletion. Signed-in account and server-data operations use the local OMI backend; offline edits are queued when that backend cannot be reached.

Admins can review usage and manage questions at `/admin`; `/admin/questions` provides validated create/edit/duplicate/delete and JSON import/export tools. These routes are guarded by the frontend role check, while the API remains responsible for enforcing admin authorization.

Communication practice is available at `/practice`, with self-introduction, guided STAR, filler-word, speaking-pace, and daily challenge drills using the normal interview and report flow. Practice question content is currently English. Standard interview voice uses local Whisper transcription and local Piper speech through the Offline PDF Coach service; it does not use browser speech recognition or require internet. The installed Piper voice currently supports English only.

Hindi and Telugu translations are complete in key coverage. New Profile and Settings translations are listed for native-speaker review in [`Frontend/src/i18n/NEEDS_NATIVE_REVIEW.md`](./Frontend/src/i18n/NEEDS_NATIVE_REVIEW.md).

## Frontend setup

The React/Vite frontend lives in [`Frontend/`](./Frontend/).

```powershell
cd Frontend
npm install
Copy-Item .env.example .env
npm run dev
```

Set `VITE_API_URL` to the backend API base URL and `VITE_USE_MOCK` to `true` or `false` in `Frontend/.env`. Authentication and guest mode are implemented in Phase 1; mock accounts are stored in this browser and mock passwords are stored as salted Web Crypto PBKDF2 digests.

For mock-mode manual testing, set `VITE_USE_MOCK=true` in `Frontend/.env`, then run `npm run dev`. Register an account, refresh to verify session restoration, sign out and back in, or choose **Try as guest** to verify the persistent guest notice.

Run the frontend checks from `Frontend/`:

```powershell
npm test
npm run build
```

## API contract

[`API_CONTRACT.md`](./API_CONTRACT.md) documents the implemented backend routes, request/response shapes, authentication, and frontend/backend mismatches. [`00_SHARED_API_CONTRACT.md`](./00_SHARED_API_CONTRACT.md) is retained as the earlier proposed draft.

## Project documentation

- [Project architecture](./docs/PROJECT_ARCHITECTURE.md)
- [Development guide](./docs/DEVELOPMENT_GUIDE.md)
- [User manual and manual QA checklist](./docs/USER_MANUAL.md)

## Known limitations

- The standalone Offline PDF Coach and OMI's standard voice interview use locally installed Whisper and Piper. Voice input requires browser microphone recording support, and the installed Piper voice currently supports English only.
- Resume extraction requires an authenticated account and the local OMI backend.
- Local mock questions and practice question content do not populate or translate the remote question bank.
- The frontend admin guard is only a usability layer; the server must enforce permissions.
- Lighthouse scores and a real-backend end-to-end run have not been reported unless run against a deployment; see the manual QA checklist.
