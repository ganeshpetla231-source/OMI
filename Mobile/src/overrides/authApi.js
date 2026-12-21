// Mobile sign-in: the cloud account works as on the web, the session lasts until the person signs out,
// and a returning person can sign in on this phone without internet.
import { apiClient } from '../../../Frontend/src/services/api/client.js';
import { rememberAccount, signInOffline, updateRememberedSession } from './offlineAccounts.js';
import { rememberForCloudRefresh } from './cloudSession.js';

const CLIENT = 'android';
// The free cloud tier can take close to a minute to wake up.
const AUTH_TIMEOUT_MS = 70_000;

function unreachable(error) {
  return error?.code === 'NETWORK_ERROR' || error?.code === 'REQUEST_TIMEOUT' || error?.status === 0 || error?.status >= 500 || error?.status === 429;
}

function offlineError(message) {
  const error = new Error(message);
  error.code = 'NETWORK_ERROR';
  error.status = 0;
  return error;
}

export const realAuthApi = {
  async register(payload) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw offlineError('Creating an account needs internet once. You can continue as a guest offline, or sign in later.');
    }
    const response = await apiClient.post('/auth/register', { ...payload, client: CLIENT }, { timeout: AUTH_TIMEOUT_MS });
    await rememberAccount(payload.email, payload.password, response.data);
    return response.data;
  },
  async login(payload) {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw offlineError('offline');
      const response = await apiClient.post('/auth/login', { ...payload, client: CLIENT }, { timeout: AUTH_TIMEOUT_MS });
      localStorage.removeItem('omi_cloud_session_expired');
      await rememberAccount(payload.email, payload.password, response.data);
      return response.data;
    } catch (error) {
      if (!unreachable(error)) throw error;
      const session = await signInOffline(payload.email, payload.password);
      if (!session) {
        throw offlineError('No internet connection. Sign in once with internet on this phone; after that you can sign in offline.');
      }
      rememberForCloudRefresh(payload.email, payload.password);
      return session;
    }
  },
  async logout() {
    try {
      const response = await apiClient.post('/auth/logout');
      return response.data;
    } catch (error) {
      // Signing out of the phone always works; the cloud session simply stays valid until it expires.
      if (unreachable(error)) return null;
      throw error;
    }
  },
  async getMe() {
    const response = await apiClient.get('/auth/me');
    const user = response.data?.user ?? response.data;
    if (user?.id) updateRememberedSession(user.id, { user });
    return user;
  },
  async changePassword(payload) {
    const response = await apiClient.put('/auth/change-password', { ...payload, client: CLIENT });
    try {
      const user = JSON.parse(localStorage.getItem('talkready_user') || 'null');
      if (user?.id && response.data?.token) updateRememberedSession(user.id, { token: response.data.token });
    } catch {
      // The new token is still saved by the app.
    }
    return response.data;
  },
};
