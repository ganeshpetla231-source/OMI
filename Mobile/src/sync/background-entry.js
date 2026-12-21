// Runs inside the headless WebView that Android's WorkManager starts when the phone is online, even
// when OMI is closed. It shares the app's storage (same origin), uploads everything pending, and
// reports the result to the native worker.
import '../runtime/polyfills.js';
import { syncEverything } from './syncEngine.js';

function finish(result) {
  const bridge = globalThis.OmiSyncBridge;
  const payload = JSON.stringify(result);
  if (bridge?.finish) bridge.finish(payload);
  else console.log('[omi-background-sync]', payload);
}

syncEverything()
  .then((summary) => finish({ ok: summary.errors.length === 0, ...summary }))
  .catch((error) => finish({ ok: false, errors: [error.message], pending: 1 }));
