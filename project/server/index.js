import { createApp } from './app.js';
import { config } from './env.js';

const app = createApp();
app.listen(config.port, '127.0.0.1', () => {
  console.log(`Offline interview API listening at http://127.0.0.1:${config.port}`);
  void app.locals.documentProcessor.recover().catch((error) => {
    console.error('Could not resume queued PDF processing:', error);
  });
});
