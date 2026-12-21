// Hosts the OMI coach server (project/server/app.js) inside the app. Loaded lazily after the request
// interceptor is installed, so the coach's Ollama client talks to the on-device model bridge.
import questionBank from '../../../Frontend/src/assets/seed/questions.bank.en.json?raw';
import { createApp } from '../../../project/server/app.js';
import { createAIInterviewer } from '../../../project/server/ai-interviewer.js';
import { ollama } from '../../../project/server/ollama.js';
import { documentStorage } from '../../../project/server/storage.js';
import { documentProcessor as defaultDocumentProcessor } from '../../../project/server/pdf-processing.js';
import * as vfs from './node/vfs.js';
import { QUESTION_BANK_PATH, config } from './coach/env.js';
import { speech } from './coach/speech.js';
import { currentOwner } from './coach/owner.js';
import { cloudOutboxPath } from './coachCloudSync.js';
import { requestBackgroundSync } from './native/sync.js';

// The coach deletes each uploaded PDF once its text is indexed. A signed-in user's PDF is first copied
// to the cloud outbox so it can still be backed up when the phone next has internet.
function createOutboxDocumentProcessor(processor) {
  return {
    ...processor,
    async enqueue(id, ownerId) {
      if (!String(ownerId).startsWith('guest:')) {
        const upload = `${config.dataDir}/uploads/${id}.pdf`;
        try {
          await vfs.copyFile(upload, cloudOutboxPath(id));
          void requestBackgroundSync('pdf-uploaded');
        } catch (error) {
          console.warn('[omi-runtime] Could not keep the PDF for cloud backup:', error);
        }
      }
      return processor.enqueue(id, ownerId);
    },
  };
}

export async function startCoachServer() {
  await vfs.writeFile(QUESTION_BANK_PATH, questionBank);
  const interviewer = createAIInterviewer({
    ollama,
    documentStorage,
    speech,
    // A phone prefills prompts more slowly than a desktop GPU.
    firstTokenTimeoutMs: 15_000,
    warmupTimeoutMs: 10 * 60 * 1000,
  });
  const documentProcessor = createOutboxDocumentProcessor(defaultDocumentProcessor);
  const app = createApp({ ollama, documentStorage, speech, interviewer, documentProcessor });

  void documentProcessor.recover().catch((error) => console.error('[omi-runtime] Could not resume PDF processing:', error));
  return {
    app,
    interviewer,
    owner: currentOwner,
    async warmup() {
      const warmed = await interviewer.warmup();
      return warmed;
    },
  };
}
