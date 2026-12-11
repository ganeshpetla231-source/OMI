# OMI — Offline Mock Interview

A local-first PDF Q&A and mock-interview app. The React/Vite interface and Express API run on this computer; Ollama serves the chat and embedding models locally. PDF uploads stream to local disk, then PDF.js and bundled English/Telugu OCR process pages in the local server. Cloudinary is optional and is used only as a private background backup when its credentials are configured in `Backend/.env`; uploads continue to work locally without internet or Cloudinary credentials.

## Requirements

- Windows 10/11 x64 for the included setup scripts
- Node.js 22.13+ and npm
- Python 3.9+ for the local Piper runtime
- Ollama installed locally
- `qwen3:4b` and `nomic-embed-text` in Ollama

## Setup and start (Windows)

From PowerShell or Command Prompt, in this directory:

```bat
setup.bat
start.bat
```

`setup.bat` checks the installed tools, installs missing Node.js, Python, or Ollama using WinGet, installs npm dependencies, downloads the configured local speech/OCR assets, and pulls the configured Ollama models only when missing. Review `.env.example` before setup; setup copies it to `.env` only if `.env` does not already exist. Downloads happen during setup only. `start.bat` builds the frontend and starts the local app.

Open <http://127.0.0.1:4174>. Keep Ollama running; on Windows, its desktop app normally starts the local service. Ports, local model names, and asset sources are configured in `.env`. The app uses retrieval over the PDF; setup does not train a model.

The app accepts PDFs up to 500 MB and 2,000 pages, with numeric upload progress. Uploads are streamed to `data/uploads/`; pages are processed one at a time in the local server, with page progress and chunks saved after each page. An interrupted job resumes when the server starts again. A document can be used as soon as its first chunks are embedded. Scanned pages use local English and Telugu OCR. Completed text, page-aware embeddings, and uploaded PDFs are retained locally under `data/`. When Cloudinary is configured, PDF and WAV backups run in the background as authenticated assets and retry after connection failures. Password-protected and invalid PDFs report explicit errors.

Offline PDF Coach answers use only the most relevant PDF excerpts and display their source pages. If the PDF does not contain enough information, the app says so instead of filling the gap with general knowledge.

## Unlimited, resumable interviews

Start an interview with a topic, difficulty, and optional PDF. Questions are generated one at a time with no question or time limit. The local model tracks asked questions, covered concepts, and weak areas; after the main coverage is complete it switches to deeper follow-ups. Repeated question embeddings are cached locally, PDF context is bounded, and evaluation prepares the next question in the same model response. Each turn and the final report show local model response time. Use **Pause and save** to leave an active session, then select it under **Recent sessions** to resume. Answers are saved before evaluation, so a saved answer can be retried if the app or local model stops. Use **End interview** when ready to create the final report.

## Local voice

Use **Hear question** to play a question with the configured local Piper voice. Record an answer in clips up to 30 seconds; pause/resume a clip or add multiple clips, then edit the locally transcribed text before submitting. The browser converts each clip to WAV and the local Whisper.cpp model transcribes it using the selected language; the Web Speech API is not used. Local WAV copies are retained, and optional Cloudinary backups are private and asynchronous. Grant microphone permission to the local app when the browser asks. Text entry remains available as a fallback. **Skip question** records the skipped question and asks a distinct next question.

## Ask OMI AI lip sync

The Ask OMI AI panel synthesizes each completed reply sentence with the local Piper runtime. Mouth cues come from Piper's own phoneme timings, so lip sync works the same way for English, Telugu and Hindi and needs no second process; this requires `piper-tts[alignment]` (the `onnx` package), which `setup.bat` installs. Without it, cues are taken from the audio level. Audio and mouth cues are streamed to the browser in order; if speech generation fails, the text reply still appears. To use the older Rhubarb pass instead, set `LIP_SYNC_ENGINE=rhubarb` in `.env`; Rhubarb is then required at `RHUBARB_PATH`.

The backend `.env` uses these Windows-relative defaults:

```dotenv
PIPER_PYTHON=runtime/piper-venv/Scripts/python.exe
PIPER_VOICE=runtime/voices/en_US-ryan-medium.onnx
PIPER_VOICE_CONFIG=runtime/voices/en_US-ryan-medium.onnx.json
RHUBARB_PATH=runtime/rhubarb/rhubarb.exe
```

`setup.bat` installs Piper and its configured voices. Only for `LIP_SYNC_ENGINE=rhubarb`, install Rhubarb from the Windows release zip (for example, `Rhubarb-Lip-Sync-1.14.0-Windows.zip`) into the configured path. From `project/`, PowerShell can extract it and copy the executable even if the zip contains a nested directory:

```powershell
New-Item -ItemType Directory -Force .\runtime\rhubarb | Out-Null
Expand-Archive "$env:USERPROFILE\Downloads\Rhubarb-Lip-Sync-1.14.0-Windows.zip" "$env:TEMP\rhubarb-lip-sync" -Force
$rhubarb = Get-ChildItem "$env:TEMP\rhubarb-lip-sync" -Filter rhubarb.exe -Recurse | Select-Object -First 1
if (-not $rhubarb) { throw 'rhubarb.exe was not found in the extracted release.' }
Copy-Item $rhubarb.FullName .\runtime\rhubarb\rhubarb.exe
```

Add the character artwork under `../Frontend/public/avatar/`:

```text
avatar/
  head.png
  blink.png
  mouth_A.png
  mouth_B.png
  mouth_C.png
  mouth_D.png
  mouth_E.png
  mouth_F.png
  mouth_G.png
  mouth_H.png
  mouth_X.png
```

`head.png` should have a transparent/blank mouth area; the mouth and eye overlays are positioned relative to its canvas. Adjust `mouthPosition` and `blinkPosition` in `Frontend/src/components/interviewer/OmiAvatar.jsx` to fit the artwork. Start the app from `project/` with `.\start.bat`; the avatar audio controls are in the Ask OMI AI panel.

## Verify offline operation

1. Complete setup and start Ollama while internet access is available; confirm both models are present with `ollama list`.
2. Stop the app, disconnect the computer from the internet using your normal network controls, and run `start.bat` from the repository root.
3. Open <http://127.0.0.1:4174>, upload a PDF (including a scanned page if available), ask a question, and complete an interview.
4. Confirm the app works locally. The required model weights and npm dependencies must already be downloaded; the app does not fetch models or browser assets at runtime.
5. From the repository root, run `.\offline-check.ps1`; inspect `offline-report.txt`. A non-zero exit means one or more local checks failed or the public HTTPS probe was reachable.

For a quick local service check, open <http://127.0.0.1:4174/api/health>. It reports whether Ollama and both configured models are available. The app binds to loopback (`127.0.0.1`) and does not expose a network listener.

## Training data and fine-tuning

The separate `training/` folder prepares style-only chat examples. PDF facts must continue to come from retrieval, not fine-tuning.

```powershell
python -m pip install -r training/requirements.txt
python training/download.py
python training/prepare.py --seed 42
python -m unittest discover -s training/tests -t . -v
```

`download.py` prints each dataset's Hub license, skips a source without a declared license, and never overwrites an existing raw file. `software` has no declared license and is skipped by default; only download it after reviewing and explicitly approving it with `python training/download.py --approve-unlicensed`. Inspect and update `training/sources.json` if the upstream license or column names change. Raw files live in `data/raw/`; prepared deterministic 90/5/5 splits are written to the ignored `data/processed/` directory. Add optional, reviewed examples to `data/mine.jsonl` using the same three-message system/user/assistant structure.

To fine-tune the interview dataset, upload `data/raw/interview.jsonl` to `MyDrive/omi/data/raw/interview.jsonl`, then open `training/train.ipynb` in Colab with a Tesla T4 runtime. The notebook validates the JSONL, removes exact duplicate question/answer pairs, and creates fixed-seed 90/5/5 splits (6,818 unique pairs expected). It trains the Qwen3-4B Thinking 2507 base with Unsloth 4-bit QLoRA, rank 16, and a 2,048-token context. Training defaults to one epoch; set `NUM_TRAIN_EPOCHS` to 2 before starting if desired.

Checkpoints, including optimizer state, are saved to Drive every 200 steps and the notebook resumes from the newest checkpoint when rerun with the same settings. It also saves `trainer_state.json`, training logs, a loss curve, the adapter, full-test-split base/fine-tuned loss metrics, and ten side-by-side generated test examples. Because the source repeats question wording with different answers, the splits are disjoint by exact question/answer pair; the notebook reports any question-text overlap. PASS/FAIL checks and dataset/model metadata are recorded in the Drive run manifest. Colab requires internet for package and base-model downloads; the exported model can run locally in Ollama without internet.

At the end, the notebook exports a merged Q4_K_M GGUF and a Modelfile into a run-specific Drive `ollama/` folder. Download both files into the same local folder and run:

```powershell
ollama create omi-qwen3-interview-finetuned -f Modelfile
```

To use it for the AI Interviewer, set `INTERVIEWER_MODEL=omi-qwen3-interview-finetuned` in `.env` and restart the app. Set `OLLAMA_CHAT_MODEL` to the same name as well if the rest of the app should use the fine-tuned model. The embedding model remains `nomic-embed-text`.

The AI Interviewer prepares the browser's selected local model in the background when the feature opens and keeps it warm for 30 minutes. This avoids switching models just because a cold model missed the initial response timeout. Regular teaching topics skip interview-question retrieval so they do not pay for unrelated embedding work.

To compare the configured base and fine-tuned Ollama models against 30 held-out examples:

```powershell
python training/evaluate.py
```

This writes `training/evaluation-results.jsonl` with reference, base, and fine-tuned answers for side-by-side review. Both Ollama models must be available locally.

## Tests

```powershell
npm test
npm run build
cd ..
npm run test:offline
python -m unittest discover -s training/tests -t . -v
```
