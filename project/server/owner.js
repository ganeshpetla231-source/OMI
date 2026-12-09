import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.js';

const COOKIE_NAME = 'omi_guest';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

async function readOrCreateSecret(file) {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const secret = randomBytes(32);
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, secret, { flag: 'wx', mode: 0o600 });
    return secret;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return fs.readFile(file);
  }
}

function signGuestId(id, secret) {
  return createHmac('sha256', secret).update(id).digest('base64url');
}

function guestCookie(request, id, signature) {
  const secure = request.secure ? '; Secure' : '';
  return `${COOKIE_NAME}=${id}.${signature}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure}`;
}

export function expireGuestCookie(request, response) {
  const secure = request.secure ? '; Secure' : '';
  response.append(
    'Set-Cookie',
    `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`
  );
}

function cookieValue(request) {
  const cookies = String(request.headers.cookie || '').split(';');
  const entry = cookies.map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(`${COOKIE_NAME}=`));
  return entry ? entry.slice(COOKIE_NAME.length + 1) : '';
}

function validGuestId(value, secret) {
  const match = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]+)$/iu.exec(value);
  if (!match) return null;
  const expected = Buffer.from(signGuestId(match[1], secret));
  const supplied = Buffer.from(match[2]);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  return match[1];
}

async function verifyWithBackend(token, backendAuthUrl, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(backendAuthUrl, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new AppError(503, 'AUTH_SERVICE_UNAVAILABLE', 'The local account service is unavailable. Start OMI and retry.');
  }
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) {
    throw new AppError(503, 'AUTH_SERVICE_UNAVAILABLE', `The local account service returned HTTP ${response.status}.`);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new AppError(502, 'AUTH_SERVICE_INVALID_RESPONSE', 'The local account service returned an invalid identity response.');
  }
  const userId = body?.data?.id;
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new AppError(502, 'AUTH_SERVICE_INVALID_RESPONSE', 'The local account service did not return a verified account identity.');
  }
  return userId;
}

export function createOwnerMiddleware({
  backendAuthUrl,
  guestSecretPath,
  fetchImpl = fetch,
  verifyToken,
}) {
  let secretPromise;
  const getSecret = () => {
    if (!secretPromise) {
      secretPromise = readOrCreateSecret(guestSecretPath).catch((error) => {
        secretPromise = null;
        throw error;
      });
    }
    return secretPromise;
  };

  return async (request, response, next) => {
    try {
      const authorization = request.get('authorization');
      if (authorization) {
        const match = /^Bearer ([^\s]+)$/u.exec(authorization);
        if (!match) throw new AppError(401, 'INVALID_SESSION', 'Sign in again to continue.');
        const userId = await (verifyToken
          ? verifyToken(match[1])
          : verifyWithBackend(match[1], backendAuthUrl, fetchImpl));
        if (!userId) throw new AppError(401, 'INVALID_SESSION', 'Sign in again to continue.');
        request.ownerId = userId;
        request.ownerType = 'account';
        next();
        return;
      }

      const secret = await getSecret();
      const existingId = validGuestId(cookieValue(request), secret);
      const id = existingId || randomUUID();
      if (!existingId) {
        response.append('Set-Cookie', guestCookie(request, id, signGuestId(id, secret)));
      }
      request.ownerId = `guest:${id}`;
      request.ownerType = 'guest';
      next();
    } catch (error) {
      next(error);
    }
  };
}
