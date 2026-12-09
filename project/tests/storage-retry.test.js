import test from 'node:test';
import assert from 'node:assert/strict';
import { withFileRetry } from '../server/storage.js';

function lockedError(code) {
  return Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
}

test('a briefly locked file (Windows EPERM, EACCES, EBUSY) is retried until it succeeds', async () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    let attempts = 0;
    const result = await withFileRetry(async () => {
      attempts += 1;
      if (attempts < 3) throw lockedError(code);
      return 'saved';
    }, [0, 0, 0]);
    assert.equal(result, 'saved');
    assert.equal(attempts, 3);
  }
});

test('a file that stays locked still fails after the retries', async () => {
  let attempts = 0;
  await assert.rejects(
    withFileRetry(async () => {
      attempts += 1;
      throw lockedError('EPERM');
    }, [0, 0]),
    /EPERM/u
  );
  assert.equal(attempts, 3);
});

test('other file errors are not retried', async () => {
  let attempts = 0;
  await assert.rejects(
    withFileRetry(async () => {
      attempts += 1;
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    }, [0, 0]),
    /missing/u
  );
  assert.equal(attempts, 1);
});
