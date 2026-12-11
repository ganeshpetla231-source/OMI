import { createApp } from './app.js';
import { config } from './env.js';
import { cloudinarySync } from './cloudinarySync.js';

const app = createApp();
async function start() {
  try {
    const warmed = await app.locals.interviewer.warmup();
    console.log(`[ready] Ask Omi models warmed: ${(warmed.models || [warmed.model]).filter(Boolean).join(', ')}.`);
    if (warmed.questionBankIndexed) console.log('[ready] Local question-bank embeddings are indexed.');
  } catch (error) {
    console.error(`[warning] AI Interviewer model warmup failed: ${error.message}`);
  }
  try {
    const voices = await app.locals.speech.warmup();
    console.log(`[ready] Piper voice workers warmed: ${Object.entries(voices).filter(([, available]) => available).map(([language]) => language).join(', ') || 'none'}.`);
  } catch (error) {
    console.error(`[warning] Piper voice worker warmup failed: ${error.message}`);
  }
  const server = app.listen(config.port, '127.0.0.1', () => {
    console.log(`Offline interview API listening at http://127.0.0.1:${config.port}`);
    void app.locals.documentProcessor.recover().catch((error) => {
      console.error('Could not resume queued PDF processing:', error);
    });
    cloudinarySync.start();
  });
  const shutdown = () => {
    server.close(() => {
      void app.locals.speech.close().catch((error) => {
        console.error(`[warning] Could not close Piper voice workers cleanly: ${error.message}`);
      });
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  server.requestTimeout = 2 * 60 * 60 * 1000;
}

void start();
