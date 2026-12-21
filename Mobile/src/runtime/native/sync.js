// JavaScript side of the native OmiSync plugin: Android WorkManager runs OMI's sync engine whenever
// the phone has a network connection, including when the app is closed.
import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './platform.js';

export const OmiSync = registerPlugin('OmiSync');

let pending;

export function requestBackgroundSync(reason = 'change') {
  if (!isNativeApp()) return Promise.resolve();
  // Collapse bursts of changes into one scheduling call.
  if (!pending) {
    pending = new Promise((resolve) => setTimeout(resolve, 250))
      .then(() => OmiSync.schedule({ reason }))
      .catch((error) => console.warn('[omi-sync] Could not schedule background sync:', error))
      .finally(() => { pending = undefined; });
  }
  return pending;
}

export function reportSyncResult(result) {
  if (!isNativeApp()) return Promise.resolve();
  return OmiSync.finished({ result: JSON.stringify(result) }).catch(() => undefined);
}
