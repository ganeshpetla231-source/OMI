# OMI

OMI is an offline-first mock interview practice application.

## Run the project

From the repository root:

```powershell
.\start.bat
```

This starts the MongoDB Windows service if needed, local Ollama, the OMI backend API on port `5000`, the frontend on port `5173`, and the local PDF interview coach on port `4174`. It reports a clear startup error if a required service is missing or fails. You can also run `npm run dev` from the repository root.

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
