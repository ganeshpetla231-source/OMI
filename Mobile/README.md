# OMI for Android

The OMI Android app is the complete OMI web app (every page: dashboard, practice, question bank,
notes, resume, interview setup and interview, Offline PDF Coach, Ask Omi, reports, feedback,
profile, settings, help, admin) running inside the app, with everything that the desktop version
gets from local servers running **on the phone itself**:

| Desktop service                     | On the phone                                                   |
| ----------------------------------- | -------------------------------------------------------------- |
| Ollama (`qwen3`, `nomic-embed-text`) | llama.cpp (native) with Qwen2.5 1.5B Instruct Q4_K_M and nomic-embed-text v1.5 Q4_K_M, inside the APK |
| Offline PDF Coach server (`project/server`) | The same server code, run in the app (`src/runtime`): PDF text + OCR, indexing, PDF Q&A, Ask Omi |
| Whisper (`whisper-cli`)             | Whisper base (int8) through sherpa-onnx, inside the APK         |
| Piper (Python)                      | Piper voices (English, Hindi) through sherpa-onnx, inside the APK; Telugu uses the phone's own offline voice |
| OMI backend (`Backend/`)            | Only for sign-in and cloud backup. Everything else works without it. |

No SIM, Wi‑Fi, or internet is needed to use the app. Internet is only used to create an account,
to sign in the first time on a phone, and to back up to the cloud.

## Offline and sync behaviour

- **Guest mode** works fully offline from the first launch.
- **Signing in** keeps the person signed in until they sign out (the cloud issues long-lived
  sessions to the Android client). After signing in once on a phone, the person can sign in again
  on that phone without internet (only a salted PBKDF2 digest of the password is stored).
- **Everything created offline is saved on the phone first**: interviews, answers, reports, notes,
  resumes (read on the phone, so resume questions work offline), profile/settings changes, Offline
  PDF Coach PDFs, and recorded answers.
- **Uploads happen automatically when the phone is online — even when OMI is closed.** Android
  WorkManager runs a background job as soon as a connection is available (and every 15 minutes while
  anything is waiting, also after a restart). The job opens a hidden WebView on the app's own origin
  and runs the same sync engine the open app uses (`src/sync`). PDFs are uploaded through the OMI
  backend (`POST /api/device-uploads`), which stores them in Cloudinary; Cloudinary keys never ship
  in the APK.
- If the cloud rejects the saved session (for example after signing out on the website), the phone
  keeps working on its local data and cloud backup pauses until the person signs in again.

## Build

Requirements (installed under `C:\Android` on the build PC): JDK 21, Android SDK (platform 37,
build-tools 37, NDK 27.2.12479018, CMake 3.22.1).

```powershell
cd Mobile
npm install
npm run assets        # one time: downloads/places models, speech engines, llama.cpp (cached in native-deps/)
npm run apk:debug     # web build + Capacitor sync + Gradle; APK in android/app/build/outputs/apk/debug/
```

`npm run apk:release` builds a release APK; pass a signing key with Gradle properties
`omi.keystore`, `omi.keystorePassword`, `omi.keyAlias`, `omi.keyPassword`
(for example in `%USERPROFILE%\.gradle\gradle.properties`). Build only for phones with
`node scripts/gradle.js assembleRelease -Pomi.abis=arm64-v8a`.

The cloud API address is `VITE_API_URL` in `.env.production`. The backend must allow the app's
origin `https://localhost` in `CLIENT_URLS` (already added to `render.yaml`).

## Tests

```powershell
npm test               # unit tests for the on-device runtime (Node)
npm run test:browser   # the whole runtime in desktop Chromium (uses this PC's Ollama for the model)
npm run build:devicetest; npx cap sync android; node scripts/gradle.js assembleDebug
npm run test:device    # on an emulator/phone: models, speech, PDF coach, airplane mode, background sync
```

The device test runs a local stand-in for the cloud (`scripts/test-cloud-server.cjs`: the real
backend on an in-memory MongoDB, with Cloudinary replaced by a folder) and reaches it through
`adb reverse`.

## Phone requirements

- Android 8.0 or newer, 64-bit ARM with ARMv8.2 dot-product support (most phones from 2018 on).
- About 4 GB RAM or more recommended; about 3 GB free storage (the APK, plus a one-time copy of the
  model on first launch).
- Telugu speech output needs a Telugu voice in Android's text-to-speech settings (Google's speech
  services provide one that works offline). English and Hindi voices are built in.

## How it fits together

- `src/main.js` starts `src/runtime/bootstrap.js`, then the unchanged web app (`Frontend/src`).
- `src/runtime/interceptor.js` sends the app's local-service requests (`/coach-api/*`, the coach
  frame's `/api/*`, and Ollama's `127.0.0.1:11434`) to the in-app runtime; cloud requests go to
  the network.
- `src/runtime/coachServer.js` runs `project/server/app.js` with an Express-compatible router
  (`express.js`), an IndexedDB file system (`node/vfs.js`), and on-device replacements for its
  Ollama, Whisper/Piper, owner, and cloud-backup modules (`coach/`, `ollamaBridge.js`).
- `src/overrides/` are the few web-app modules that behave differently on the phone (sign-in,
  resumes, cloud URL). They are swapped in at build time by `vite.mobile.config.js`.
- `android/app/src/main/cpp/omi_llm.cpp` is the llama.cpp engine; `java/com/omi/interview/` holds the
  Capacitor plugins `OmiLlm`, `OmiSpeech`, `OmiSync` and the background `SyncWorker`.
