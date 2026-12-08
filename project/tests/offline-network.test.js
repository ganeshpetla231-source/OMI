import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

test('offline backend test mode blocks external fetch and HTTP requests', async () => {
  await assert.rejects(fetch('https://example.com'), { code: 'OFFLINE_NETWORK_BLOCKED' });
  assert.throws(() => https.request('https://example.com'), { code: 'OFFLINE_NETWORK_BLOCKED' });
  assert.throws(() => net.connect(443, 'example.com'), { code: 'OFFLINE_NETWORK_BLOCKED' });
  await assert.rejects(dns.promises.lookup('example.com'), { code: 'OFFLINE_NETWORK_BLOCKED' });
  await assert.rejects(dns.promises.resolve4('example.com'), { code: 'OFFLINE_NETWORK_BLOCKED' });
});

test('offline backend test mode permits loopback connections', async () => {
  const error = await fetch('http://127.0.0.1:1').catch((cause) => cause);
  assert.notEqual(error.code, 'OFFLINE_NETWORK_BLOCKED');
});
