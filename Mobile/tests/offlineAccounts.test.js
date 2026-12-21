import { beforeEach, describe, expect, test } from 'vitest';
import { hasRememberedAccount, rememberAccount, signInOffline, updateRememberedSession } from '../src/overrides/offlineAccounts.js';

describe('offline sign-in', () => {
  beforeEach(() => localStorage.clear());

  test('a person who signed in once can sign in again without internet', async () => {
    await rememberAccount('Student@Example.com', 'Password1', { user: { id: 'u1', name: 'S' }, token: 'jwt-1' });
    expect(hasRememberedAccount('student@example.com')).toBe(true);
    expect(localStorage.getItem('omi_offline_accounts')).not.toContain('Password1');
    await expect(signInOffline('student@example.com', 'Password1')).resolves.toEqual({ user: { id: 'u1', name: 'S' }, token: 'jwt-1', offline: true });
  });

  test('a wrong password or unknown account is refused', async () => {
    await rememberAccount('a@example.com', 'Password1', { user: { id: 'u1' }, token: 't' });
    await expect(signInOffline('a@example.com', 'wrong')).resolves.toBeNull();
    await expect(signInOffline('b@example.com', 'Password1')).resolves.toBeNull();
  });

  test('a refreshed cloud session replaces the saved token', async () => {
    await rememberAccount('a@example.com', 'Password1', { user: { id: 'u1' }, token: 'old' });
    updateRememberedSession('u1', { token: 'new' });
    await expect(signInOffline('a@example.com', 'Password1')).resolves.toMatchObject({ token: 'new' });
  });
});
