// Starts OMI's on-device runtime before the web app renders: request routing to the in-app coach
// server and model bridge, the one-time model setup, and automatic cloud sync.
import './polyfills.js';
import { App } from '@capacitor/app';
import { Network } from '@capacitor/network';
import { installInterceptor } from './interceptor.js';
import { handleOllamaRequest } from './ollamaBridge.js';
import { isNativeApp } from './native/platform.js';
import { onPrepareProgress, prepareModels } from './native/llm.js';
import { reportSyncResult } from './native/sync.js';

let originalFetch;
let serverPromise;

function coachServer() {
  if (!serverPromise) {
    serverPromise = import('./coachServer.js')
      .then((module) => module.startCoachServer())
      .catch((error) => {
        serverPromise = undefined;
        throw error;
      });
  }
  return serverPromise;
}

async function bodyAsText(body) {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (typeof body.text === 'function') return body.text();
  return String(body);
}

export async function dispatch({ kind, method, url, headers, body, signal }) {
  if (kind === 'model') {
    return handleOllamaRequest({ method, url, body: await bodyAsText(body), signal, fetchImpl: originalFetch });
  }
  const server = await coachServer();
  return server.app.handle({ method, url, headers, body, signal });
}

originalFetch = installInterceptor(window, dispatch);
window.__omiRuntime = { dispatch, coachServer };

function showSetupNotice() {
  const notice = document.createElement('div');
  notice.setAttribute('role', 'status');
  notice.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:2147483000;padding:12px 14px;border-radius:12px;background:#312e81;color:#fff;font:500 14px/1.4 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25);display:none';
  document.body.appendChild(notice);
  return {
    update(text) {
      notice.textContent = text;
      notice.style.display = 'block';
    },
    hide() {
      notice.remove();
    },
  };
}

async function prepareOnDeviceAi() {
  const notice = showSetupNotice();
  const progress = onPrepareProgress((event) => {
    if (event.stage === 'copy') notice.update(`Setting up on-device AI (one time only)… ${Math.round(event.percent || 0)}%`);
    else if (event.stage === 'load') notice.update('Loading the on-device AI model…');
  });
  try {
    await prepareModels();
    notice.hide();
    // Index the question bank for Ask Omi in the background (cached on the phone after the first run).
    const server = await coachServer();
    setTimeout(() => {
      void server.warmup().catch((error) => console.warn('[omi-runtime] Interviewer warm-up:', error.message));
    }, 15000);
  } catch (error) {
    notice.update(`On-device AI could not start: ${error.message}`);
    setTimeout(() => notice.hide(), 10_000);
  } finally {
    progress.remove();
  }
}

let sessionNoticeShown = false;

async function refreshCloudSessionIfNeeded(force = false) {
  const { cloudRefreshPending, refreshCloudSession } = await import('../overrides/cloudSession.js');
  if (cloudRefreshPending()) {
    const result = await refreshCloudSession({ force });
    if (result.refreshed) return;
  }
  if (localStorage.getItem('omi_cloud_session_expired') === 'true' && localStorage.getItem('talkready_token') && !sessionNoticeShown) {
    sessionNoticeShown = true;
    const notice = showSetupNotice();
    notice.update('Cloud backup is paused: sign out and sign in again while online. Everything you do stays saved on this phone.');
    setTimeout(() => notice.hide(), 12_000);
  }
}

async function syncWhenOnline(reason) {
  const { syncEverything, scheduleIfPending } = await import('../sync/syncEngine.js');
  const status = await Network.getStatus().catch(() => ({ connected: navigator.onLine }));
  if (status.connected) {
    await refreshCloudSessionIfNeeded().catch(() => undefined);
    const summary = await syncEverything().catch((error) => ({ errors: [error.message] }));
    void reportSyncResult({ reason, foreground: true, ...summary });
  }
  await scheduleIfPending(reason);
}

if (isNativeApp()) {
  const start = () => {
    // Let the intro and first screen render smoothly before the 1.2 GB model is read and loaded.
    const whenIdle = (callback) => (window.requestIdleCallback ? window.requestIdleCallback(callback, { timeout: 4000 }) : setTimeout(callback, 0));
    setTimeout(() => whenIdle(() => { void prepareOnDeviceAi(); }), 6000);
    setTimeout(() => whenIdle(() => { void syncWhenOnline('app-start'); }), 3000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  void Network.addListener('networkStatusChange', (status) => {
    if (status.connected) void syncWhenOnline('network-connected');
  });
  void App.addListener('resume', () => { void syncWhenOnline('app-resume'); });
  void App.addListener('pause', () => {
    void import('../sync/syncEngine.js').then(({ scheduleIfPending }) => scheduleIfPending('app-pause'));
  });
  window.addEventListener('omi:cloud-session-expired', () => {
    void refreshCloudSessionIfNeeded(true).catch(() => undefined);
  });
  for (const event of ['talkready:sync-queue-changed', 'omi:coach-files-changed']) {
    window.addEventListener(event, () => {
      void import('../sync/syncEngine.js').then(({ scheduleIfPending }) => scheduleIfPending(event));
    });
  }
}

// Device-test builds only (`vite build --mode devicetest`): hooks the automated device test uses.
if (import.meta.env.VITE_DEVICE_TEST === 'true') {
  window.__omiTest = {
    async signIn({ name, email, password }) {
      const { realAuthApi } = await import('../overrides/authApi.js');
      const { saveAuth } = await import('../../../Frontend/src/utils/authStorage.js');
      let session;
      try {
        session = await realAuthApi.register({ name, email, password });
      } catch {
        session = await realAuthApi.login({ email, password });
      }
      saveAuth(session);
      return session;
    },
    async createNote(note) {
      const { notesApi } = await import('../../../Frontend/src/services/api/notesApi.js');
      return notesApi.create(note);
    },
    async pendingCount() {
      const { pendingCount } = await import('../sync/syncEngine.js');
      return pendingCount();
    },
    async scheduleBackgroundSync() {
      const { scheduleIfPending } = await import('../sync/syncEngine.js');
      return scheduleIfPending('device-test');
    },
  };
}
