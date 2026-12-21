import axios from 'axios';
import { clearAuth, TOKEN_KEY } from '../../utils/authStorage';
import { localServiceUrl } from '../../utils/localServiceUrl';

let unauthorizedHandler = null;
// Set by the Android build (Mobile/): sessions persist until the person signs out.
const persistentSession = import.meta.env.VITE_PERSISTENT_SESSION === 'true';

export const apiClient = axios.create({
  baseURL: localServiceUrl(import.meta.env.VITE_API_URL || '/api'),
  timeout: 15_000,
  // The Android app calls the cloud cross-origin with a Bearer token, so it sends no cookies.
  withCredentials: import.meta.env.VITE_API_WITH_CREDENTIALS !== 'false',
  headers: { 'Content-Type': 'application/json' },
});

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export function normalizeApiError(error) {
  const status = error.response?.status || 0;
  const body = error.response?.data;
  const timedOut = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
  const networkError = !error.response && !timedOut;
  const message = timedOut
    ? 'The request timed out while waiting for the local API. Your saved answer is safe; please retry.'
    : networkError
      ? persistentSession
        ? 'You are offline. Your work is saved on this device and backs up automatically when you are online.'
        : `Unable to reach the API at ${apiClient.defaults.baseURL}. Check the backend connection, CORS allowlist, and VITE_API_URL.`
      : body?.message || 'Something went wrong. Please try again.';
  const normalized = new Error(message);
  normalized.status = status;
  normalized.code = timedOut ? 'REQUEST_TIMEOUT' : networkError ? 'NETWORK_ERROR' : body?.code || 'API_ERROR';
  normalized.errors = Array.isArray(body?.errors) ? body.errors : [];
  return normalized;
}

function shouldSkipSessionRedirect(config) {
  return /\/auth\/(?:login|register|logout|change-password)(?:[/?#]|$)/.test(config?.url || '');
}

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

apiClient.interceptors.response.use(
  (response) => {
    const body = response.data;
    if (body && typeof body === 'object' && typeof body.success === 'boolean') {
      if (!body.success) {
        const apiError = new Error(body.message || 'The request could not be completed.');
        apiError.status = response.status;
        apiError.code = body.code || 'API_ERROR';
        apiError.errors = Array.isArray(body.errors) ? body.errors : [];
        return Promise.reject(apiError);
      }
      return {
        data: body.data,
        headers: response.headers,
        status: response.status,
        ...(body.pagination ? { pagination: body.pagination } : {}),
        ...(body.message ? { message: body.message } : {}),
      };
    }
    return { data: body, headers: response.headers, status: response.status };
  },
  (error) => {
    const normalized = normalizeApiError(error);
    if (persistentSession && normalized.status === 401 && localStorage.getItem(TOKEN_KEY) && !shouldSkipSessionRedirect(error.config)) {
      // The Android app keeps the person signed in until they sign out. If the cloud rejects the saved
      // session, work continues on the phone's local data (which falls back exactly as when offline)
      // and cloud backup waits until the session is refreshed.
      localStorage.setItem('omi_cloud_session_expired', 'true');
      window.dispatchEvent(new CustomEvent('omi:cloud-session-expired'));
      const paused = new Error('Cloud backup is paused until you sign in again with internet. Your work is saved on this device.');
      paused.status = 0;
      paused.code = 'NETWORK_ERROR';
      paused.errors = [];
      return Promise.reject(paused);
    }
    if (normalized.status === 401 && !shouldSkipSessionRedirect(error.config)) {
      clearAuth();
      unauthorizedHandler?.(normalized);
      window.dispatchEvent(new CustomEvent('talkready:unauthorized', { detail: { message: 'Your session expired. Please sign in again.' } }));
    }
    return Promise.reject(normalized);
  },
);
