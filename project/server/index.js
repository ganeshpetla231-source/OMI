import { createApp } from './app.js';
import { config } from './env.js';
import { cloudinarySync } from './cloudinarySync.js';

const app = createApp();
async function start() {
  try {
    const warmed = await app.locals.interviewer.warmup();
    console.log(`[ready] AI Interviewer model ${warmed.model} is warm.`);
    if (warmed.questionBankIndexed) console.log('[ready] Local question-bank embeddings are indexed.');
  } catch (error) {
    console.error(`[warning] AI Interviewer model warmup failed: ${error.message}`);
  }
  const server = app.listen(config.port, '127.0.0.1', () => {
    console.log(`Offline interview API listening at http://127.0.0.1:${config.port}`);
    void app.locals.documentProcessor.recover().catch((error) => {
      console.error('Could not resume queued PDF processing:', error);
    });
    cloudinarySync.start();
  });
  server.requestTimeout = 2 * 60 * 60 * 1000;
}

void start();
