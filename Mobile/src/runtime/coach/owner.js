// On-device owner resolution (replaces project/server/owner.js). The phone has a single user at a
// time: the signed-in account, or the guest profile. Data stays scoped per owner exactly as before.
import { AppError } from '../../../../project/server/errors.js';

const TOKEN_KEY = 'talkready_token';
const USER_KEY = 'talkready_user';
const GUEST_MODE_KEY = 'talkready_guest_mode';
const GUEST_PROFILE_KEY = 'talkready_guest_profile';

function storedJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

export function currentOwner() {
  const token = localStorage.getItem(TOKEN_KEY);
  const user = storedJson(USER_KEY);
  if (token && user?.id) return { ownerId: String(user.id), ownerType: 'account' };
  if (localStorage.getItem(GUEST_MODE_KEY) === 'true') {
    const profile = storedJson(GUEST_PROFILE_KEY);
    if (profile?.guestId) return { ownerId: `guest:${profile.guestId}`, ownerType: 'guest' };
  }
  let deviceGuest = localStorage.getItem('omi_device_guest_id');
  if (!deviceGuest) {
    deviceGuest = crypto.randomUUID();
    localStorage.setItem('omi_device_guest_id', deviceGuest);
  }
  return { ownerId: `guest:${deviceGuest}`, ownerType: 'guest' };
}

export function expireGuestCookie() {}

export function createOwnerMiddleware() {
  return (request, _response, next) => {
    try {
      const authorization = request.get('authorization');
      if (authorization && !/^Bearer ([^\s]+)$/u.test(authorization)) {
        throw new AppError(401, 'INVALID_SESSION', 'Sign in again to continue.');
      }
      const owner = currentOwner();
      request.ownerId = owner.ownerId;
      request.ownerType = owner.ownerType;
      next();
    } catch (error) {
      next(error);
    }
  };
}
