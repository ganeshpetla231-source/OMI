// The mobile app talks to the OMI cloud API directly (the web build only allows loopback services).
import { localServiceUrl as loopbackOnly } from '../../../Frontend/src/utils/localServiceUrl.js';

const cloudApi = String(import.meta.env.VITE_API_URL || '').replace(/\/+$/u, '');

export function localServiceUrl(value) {
  if (typeof value === 'string' && cloudApi && /^https:\/\//u.test(value) && value.replace(/\/+$/u, '') === cloudApi) {
    return value;
  }
  return loopbackOnly(value);
}
