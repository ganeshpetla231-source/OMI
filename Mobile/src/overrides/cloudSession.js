// Keeps cloud backup working after an offline sign-in. If the saved cloud session was ended elsewhere
// (for example by signing out on the website), the password typed for the offline sign-in is held in
// memory only — never saved — and used once to refresh the cloud session when internet returns.
import { apiClient } from '../../../Frontend/src/services/api/client.js';
import { TOKEN_KEY, USER_KEY } from '../../../Frontend/src/utils/authStorage.js';
import { rememberAccount } from './offlineAccounts.js';

let pending = null;

export function rememberForCloudRefresh(email, password) {
  pending = { email, password };
}

export function cloudRefreshPending() {
  return Boolean(pending);
}

export async function refreshCloudSession({ force = false } = {}) {
  if (!pending) return { refreshed: false };
  if (!force) {
    try {
      await apiClient.get('/auth/me', { timeout: 30_000 });
      if (localStorage.getItem('omi_cloud_session_expired') !== 'true') {
        pending = null;
        return { refreshed: false, valid: true };
      }
    } catch (error) {
      if (error?.code === 'NETWORK_ERROR' && localStorage.getItem('omi_cloud_session_expired') !== 'true') return { refreshed: false, offline: true };
    }
  }
  const credentials = pending;
  try {
    const response = await apiClient.post('/auth/login', { ...credentials, client: 'android' }, { timeout: 70_000 });
    const session = response.data;
    const current = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
    if (!session?.token || (current?.id && String(session.user?.id) !== String(current.id))) return { refreshed: false };
    localStorage.setItem(TOKEN_KEY, session.token);
    localStorage.removeItem('omi_cloud_session_expired');
    await rememberAccount(credentials.email, credentials.password, session);
    pending = null;
    return { refreshed: true };
  } catch (error) {
    if (error?.status === 401) pending = null;
    return { refreshed: false, error: error.message };
  }
}
