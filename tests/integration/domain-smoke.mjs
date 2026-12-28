import assert from 'node:assert/strict';
import { loadSecret } from '@rep/common';
const url = 'http://auth:8080';
const headers = {
  Authorization: `Bearer ${loadSecret('REP_FRONTEND_SECRET')}`,
  'X-REP-API-Version': '1',
  'X-REP-Client-Version': '0.1.0',
};
assert.equal((await fetch(url + '/nations')).status, 401);
const roster = await fetch(url + '/nations?limit=1', { headers });
assert.equal(roster.status, 200);
assert.ok(Array.isArray((await roster.json()).data));
assert.equal((await fetch(url + '/me/sync', { headers })).status, 401);
assert.equal((await fetch(url + '/nations?limit=999', { headers })).status, 400);
assert.equal(
  (
    await fetch(url + '/bot/verify', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).status,
  404,
);
console.log('Phase 4 private domain smoke checks passed.');
