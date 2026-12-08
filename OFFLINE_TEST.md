# OMI Offline Acceptance Checklist

Use this checklist after a full laptop restart and with Wi-Fi turned off. Do not mark an item PASS unless you observed the expected result.

## Before disconnecting

1. Restart the laptop.
2. Run `.\start.bat` from the OMI repository root.
3. Confirm the terminal prints `OMI is ready: http://localhost:5173`.
4. Confirm Ollama, MongoDB, the OMI backend, the frontend, and the Offline Coach are healthy.
5. Reconnect only when prompted for this file's evidence collection step.

## Disconnect and test

Turn Wi-Fi off before opening the app. Keep mobile hotspot, Ethernet, VPN, proxies, and cloud sync disabled.

| Area | Action | Expected result | PASS/FAIL |
|---|---|---|---|
| Local startup | Open `http://localhost:5173` | OMI opens; no page is redirected to an external website |  |
| Login/Register | Register, log out, restart the frontend/backend, and log back in | Account works locally; no network login service appears |  |
| Guest role | Choose Try as Guest | Guest dashboard works; local guest data remains on the browser |  |
| Student role | Log in as a student | Dashboard, notes, resume, setup, interview, reports, and profile appear |  |
| Admin role | Log in as an admin | `/admin` and `/admin/questions` are accessible; create/edit/delete/import/export work locally |  |
| Forbidden/not-found | Open `/forbidden` and `/missing-page` | Forbidden route is handled; missing route shows the not-found page |  |
| Dashboard | Open Dashboard and refresh | Local counts and UI appear; no blank or loading-only screen remains |  |
| Practice | Start one text drill and one voice drill | Text works; voice records, transcribes locally, and/or displays a clear local service error |  |
| Question Bank | Search and filter questions | Local cached/seeded questions load; no remote request is required |  |
| Notes | Create, view, edit, and delete a note | Changes persist after refresh and restart |  |
| Resume | Upload a small resume, view it, and delete it | Resume data remains local and extraction works through the local backend |  |
| Interview Setup | Open Setup and select text mode | Setup does not mention internet or a fixed question limit |  |
| Interview Setup | Start an interview from a resume, note, or category | One question appears; no fixed 5/10/15 question count is shown |  |
| Interview workspace | Submit 30 answers | Every answer receives local feedback and a distinct next question; there is no automatic stop |  |
| End/report | Click End | Session completes and its report appears with scores and weak topics |  |
| Report history | Open report history and a report detail | Report remains after refresh/restart |  |
| Progress/compare | Open progress and compare pages | Local reports are shown; charts do not require a remote service |  |
| Profile | Edit profile/preferences and refresh | Changes persist locally or are queued and shown clearly |  |
| Settings | Change language, theme, and preferences | English/Telugu/Hindi and theme apply; settings persist |  |
| Delete data | Delete local data after entering `DELETE` | Data is removed and UI returns to a clear state |  |
| Delete account | If testing an authenticated account, enter password + `DELETE` | Local account deletion succeeds or shows the exact backend error |  |
| Offline Coach nav | Open `Offline PDF Coach` | The local coach opens inside OMI on port 4174 |  |
| Text PDF upload | Upload a 1 MB PDF and wait until ready | Processing progress advances; document becomes ready; no internet is requested |  |
| Medium PDF upload | Upload a 20 MB PDF | Progress/resume works; ready state persists after refresh |  |
| Large PDF upload | Upload a 120 MB or largest available PDF | Upload stays below or at 500 MB; processing remains stable |  |
| Scanned PDF | Upload `Scanned_React_JS_Node_Express.pdf` | Local OCR extracts text and page chunks are created |  |
| PDF selection | Select the processed PDF and ask 20 questions | Every answer is grounded; page numbers appear; ungrounded answers say the PDF lacks enough information |  |
| PDF persistence | Restart the app and reopen the document | Previously uploaded PDFs and processing state remain available |  |
| PDF interview | Start a PDF interview and answer 30 turns | Questions continue one at a time until End; feedback uses PDF evidence/page numbers |  |
| Microphone | Allow browser microphone permission and record a short answer | Browser records short segments and sends only the local Whisper request; transcript appears and can be edited |  |
| Local synthesis | Listen to a generated question or press repeat | Piper returns WAV audio locally; no browser cloud speech service is used |  |
| Telugu/Hindi/PDF voice | Select Telugu/Hindi text mode | Text UI works; English-only Piper is identified in the UI rather than falsely claiming Telugu/Hindi speech |  |
| Error handling | Stop Ollama or MongoDB briefly, then retry | UI/startup reports a readable local service error, no blank screen or fake success |  |

## Evidence to save

1. Run `.\collect-omi-status.bat` from the repository root.
2. Attach `omi-diagnostics\omi-status-<timestamp>.txt` to the result sent back.
3. Record the PDF name and size, processing time, 20-question result, 30-turn result, and any turn that failed.
4. Reconnect Wi-Fi only after saving the evidence.

