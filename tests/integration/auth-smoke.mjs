// Separate real process, no writes and no host port.
import assert from 'node:assert/strict';
import { loadSecret } from '@rep/common';
const secret = loadSecret('REP_FRONTEND_SECRET');
const url = 'http://auth:8080';
const headers = {
  Authorization: `Bearer ${secret}`,
  'X-REP-API-Version': '1',
  'X-REP-Client-Version': '0.1.0',
};
assert.equal((await fetch(url + '/health/live')).status, 200);
assert.equal((await fetch(url + '/me')).status, 401);
assert.equal((await fetch(url + '/me', { headers })).status, 401);
const status = await fetch(url + '/server/status', { headers });
assert.equal(status.status, 200);
assert.equal((await status.json()).data.status, 'unknown');
const bad = await fetch(url + '/auth/login', {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'invalid', password: 'x', clientIpv4: '8.8.8.8' }),
});
assert.equal(bad.status, 400);
console.log('Phase 3 private auth service smoke checks passed.');
