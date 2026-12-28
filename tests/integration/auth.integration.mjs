// Real MySQL + actual HTTP middleware; only disposable lab credentials/data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { loadSecret } from '@rep/common';
import {
  loadDatabaseConfig,
  createDatabasePool,
  openDatabaseConnection,
  uuidToBinary,
  transaction,
  lockUsers,
} from '@rep/database';
import { createMockIntegrations } from '@rep/integrations';
import { AuthService, tokenDigest } from '../../apps/backend/dist/auth/service.js';
import { createAuthBackend } from '../../apps/backend/dist/auth/app.js';
const config = loadDatabaseConfig();
if (
  process.env.REP_MODE !== 'test' ||
  config.database !== 'repphase2test' ||
  config.host !== 'mysql' ||
  config.port !== 3306 ||
  config.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab DB');
const backendConfig = loadDatabaseConfig({
  ...process.env,
  REP_DB_USER: 'rep_backend',
  REP_DB_PASSWORD: process.env.PHASE2_BACKEND_PASSWORD,
});
const pepper = Buffer.from(loadSecret('REP_PASSWORD_PEPPER'), 'hex');
const secret = loadSecret('REP_FRONTEND_SECRET');
const trace = randomBytes(16);
const suffix = randomBytes(5).toString('hex');
const name = `Auth_${suffix}`,
  name2 = `Setup_${suffix}`;
const password = 'Synthetic password initial!';
const newPassword = 'Synthetic password replacement!';
const uuid = randomUUID();
const fakeIp = '8.8.4.4'; // Stored as synthetic input only; never contacted.
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test('Phase 3 authentication lifecycle and concurrency', { timeout: 180000 }, async () => {
  const owner = await openDatabaseConnection(config);
  const pool = createDatabasePool(backendConfig);
  let server;
  try {
    let lookup = async () => true;
    const deliveries = [];
    const auth = await AuthService.create(
      pool,
      pepper,
      {
        online: async (id) => {
          assert.equal(id, uuid);
          return lookup();
        },
        deliver: async (id, token) => {
          assert.equal(id, uuid);
          deliveries.push(token);
        },
      },
      1,
    );
    const { app } = createAuthBackend({
      release: '0.1.0',
      frontendSecret: secret,
      auth,
      minecraft: createMockIntegrations().minecraft,
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const call = async (path, method = 'GET', body, session, extra = {}) => {
      const r = await fetch(url + path, {
        method,
        headers: {
          Authorization: `Bearer ${secret}`,
          'X-REP-API-Version': '1',
          'X-REP-Client-Version': '0.1.0',
          traceparent: `00-${trace.toString('hex')}-0123456789abcdef-00`,
          ...(session ? { 'X-REP-Session': session } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...extra,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return {
        status: r.status,
        headers: r.headers,
        body: r.status === 204 ? undefined : await r.json(),
      };
    };
    assert.equal(
      (await call('/me', 'GET', undefined, undefined, { Authorization: 'Bearer invalid' })).status,
      401,
    );
    assert.equal(
      (await call('/auth/signup', 'POST', { username: name, password, extra: 1 })).status,
      400,
    );
    assert.equal(
      (await call('/auth/signup', 'POST', { username: name, password: 'short' })).status,
      422,
    );
    const signup = await call('/auth/signup', 'POST', { username: name, password });
    assert.equal(signup.status, 201);
    const id = signup.body.data.id;
    assert.equal(
      (await call('/auth/signup', 'POST', { username: name.toLowerCase(), password })).status,
      409,
    );
    const [[before]] = await owner.execute(
      'SELECT last_login_at,login_count,password_hash FROM users WHERE id=?',
      [id],
    );
    assert.equal(before.last_login_at, null);
    assert.equal(before.login_count, '0');
    assert.match(before.password_hash, /^scrypt\$v1\$p1\$/);
    const bad = await call('/auth/login', 'POST', {
      username: name,
      password: 'Wrong synthetic password!',
    });
    const unknown = await call('/auth/login', 'POST', {
      username: `Missing_${suffix}`,
      password: 'Wrong synthetic password!',
    });
    assert.equal(bad.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(bad.body.error.code, unknown.body.error.code);
    const login = await call('/auth/login', 'POST', { username: name, password }, undefined, {
      'X-REP-Client-IP': fakeIp,
    });
    assert.equal(login.status, 200);
    const raw = login.body.data.sessionToken;
    assert.equal(login.body.data.network.status, 'pending');
    const [[after]] = await owner.execute(
      'SELECT login_count,last_login_at FROM users WHERE id=?',
      [id],
    );
    assert.equal(after.login_count, '1');
    assert.ok(after.last_login_at);
    const [[stored]] = await owner.execute(
      'SELECT token_hash,TIMESTAMPDIFF(SECOND,created_at,expires_at) AS duration FROM sessions WHERE user_id=?',
      [id],
    );
    assert.deepEqual(stored.token_hash, tokenDigest(raw));
    assert.ok(Number(stored.duration) >= 86399 && Number(stored.duration) <= 86400);
    const [[jobs]] = await owner.execute(
      'SELECT COUNT(*) AS n FROM integration_outbox WHERE origin_trace_id=?',
      [trace],
    );
    assert.equal(jobs.n, '1');
    assert.equal((await call('/me', 'GET', undefined, raw)).body.data.id, id);
    assert.equal(
      (await call('/me/network', 'GET', undefined, raw, { 'X-REP-Client-IP': fakeIp })).body.data
        .status,
      'pending',
    );
    const noLease = await call('/auth/login', 'POST', { username: name, password }, undefined, {
      'X-Forwarded-For': fakeIp,
    });
    assert.equal(noLease.body.data.network.status, 'unknown');
    const raw2 = noLease.body.data.sessionToken;
    const [[count]] = await owner.execute(
      'SELECT COUNT(*) AS n FROM ip_access_leases WHERE user_id=?',
      [id],
    );
    assert.equal(count.n, '1');
    const denied = await call('/auth/login', 'POST', { username: name, password }, undefined, {
      'X-REP-Client-IP': '8.8.8.8',
    });
    assert.equal(denied.status, 200);
    assert.equal(denied.body.data.network.status, 'capacity-exhausted');
    assert.equal((await call('/auth/logout', 'POST', {}, raw)).status, 204);
    assert.equal((await call('/me', 'GET', undefined, raw)).status, 401);
    assert.equal((await call('/me', 'GET', undefined, raw2)).status, 200);
    assert.equal((await call('/auth/logout', 'POST', {}, raw)).status, 204);
    const [[lease]] = await owner.execute(
      'SELECT COUNT(*) AS n FROM ip_access_leases WHERE user_id=?',
      [id],
    );
    assert.equal(lease.n, '1');
    await owner.execute(
      'UPDATE sessions SET created_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 25 HOUR),expires_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 HOUR) WHERE token_hash=?',
      [tokenDigest(raw2)],
    );
    assert.equal((await call('/me', 'GET', undefined, raw2)).status, 401);
    // Logout serializes with a mutation using the same user row lock.
    const active = denied.body.data.sessionToken;
    const mutationEntered = deferred(),
      mutationResume = deferred();
    const mutation = auth.withSession(active, async (c) => {
      mutationEntered.resolve();
      await mutationResume.promise;
      await c.execute('UPDATE users SET updated_at=UTC_TIMESTAMP(6) WHERE id=?', [id]);
    });
    await mutationEntered.promise;
    const logout = auth.logout(active);
    mutationResume.resolve();
    await Promise.all([mutation, logout]);
    await assert.rejects(
      auth.withSession(active, async () => {}),
      (e) => e.code === 'SESSION_INVALID',
    );
    // A mock online lookup pauses outside SQL; actual identity changes use the same user lock.
    await owner.execute(
      "INSERT INTO minecraft_accounts(user_id,uuid,username) VALUES(?,?,'LabPlayer')",
      [id, uuidToBinary(uuid)],
    );
    let entered = deferred(),
      resume = deferred();
    lookup = async () => {
      entered.resolve();
      await resume.promise;
      return true;
    };
    let pending = auth.recoverMinecraft(name);
    await entered.promise;
    try {
      await transaction(pool, async (c) => {
        await lockUsers(c, [id]);
        await c.execute('DELETE FROM minecraft_accounts WHERE user_id=?', [id]);
        await c.execute('UPDATE users SET identity_revision=identity_revision+1 WHERE id=?', [id]);
        await c.execute(
          "INSERT INTO minecraft_accounts(user_id,uuid,username) VALUES(?,?,'LabPlayer')",
          [id, uuidToBinary(uuid)],
        );
        await c.execute('UPDATE users SET identity_revision=identity_revision+1 WHERE id=?', [id]);
      });
    } finally {
      resume.resolve();
    }
    await pending;
    assert.equal(deliveries.length, 0);
    // A password reset while an external lookup is outstanding invalidates issuance too.
    const liveBeforeReset = await call('/auth/login', 'POST', { username: name, password });
    assert.equal(liveBeforeReset.status, 200);
    const operatorToken = await auth.operatorSetup(name);
    entered = deferred();
    resume = deferred();
    pending = auth.recoverMinecraft(name);
    await entered.promise;
    try {
      await auth.resetPassword(operatorToken, newPassword);
    } finally {
      resume.resolve();
    }
    await pending;
    assert.equal(deliveries.length, 0);
    assert.equal((await call('/me', 'GET', undefined, active)).status, 401);
    assert.equal(
      (await call('/me', 'GET', undefined, liveBeforeReset.body.data.sessionToken)).status,
      401,
    );
    const [[sessionsAfterReset]] = await owner.execute(
      'SELECT COUNT(*) AS n FROM sessions WHERE user_id=?',
      [id],
    );
    assert.equal(sessionsAfterReset.n, '0');
    lookup = async () => true;
    assert.equal((await call('/auth/recovery/minecraft', 'POST', { username: name })).status, 202);
    assert.equal(deliveries.length, 1);
    const token = deliveries[0];
    assert.equal((await call('/auth/reset-token/check', 'POST', { token })).body.data.valid, true);
    const replacements = await Promise.all([
      call('/auth/reset-password', 'POST', { token, password }),
      call('/auth/reset-password', 'POST', { token, password }),
    ]);
    assert.deepEqual(replacements.map((r) => r.status).sort(), [204, 422]);
    assert.equal((await call('/auth/reset-token/check', 'POST', { token })).body.data.valid, false);
    const setup = await auth.operatorSetup(name2);
    assert.equal((await call('/auth/login', 'POST', { username: name2, password })).status, 401);
    assert.equal(
      (await call('/auth/reset-password', 'POST', { token: setup, password })).status,
      204,
    );
    assert.equal((await call('/auth/login', 'POST', { username: name2, password })).status, 200);
    // Old challenge invalidation is asserted by the actual reset transaction, not by HTTP delivery.
    const expired = await auth.operatorSetup(name2);
    await owner.execute(
      'UPDATE password_reset_tokens SET created_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 2 HOUR),expires_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 HOUR) WHERE token_hash=?',
      [tokenDigest(expired)],
    );
    assert.equal(await auth.checkReset(expired), false);
    const second = await auth.operatorSetup(name2);
    const [[u2]] = await owner.execute(
      'SELECT id,auth_version,identity_revision FROM users WHERE username=?',
      [name2],
    );
    await owner.execute(
      "INSERT INTO discord_verification_tokens(user_id,token_hash,expected_username,auth_version,identity_revision,expires_at) VALUES(?,?,'lab',?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE))",
      [u2.id, randomBytes(32), u2.auth_version, u2.identity_revision],
    );
    await auth.resetPassword(second, newPassword);
    const [[remaining]] = await owner.execute(
      'SELECT COUNT(*) AS n FROM discord_verification_tokens WHERE user_id=?',
      [u2.id],
    );
    assert.equal(remaining.n, '0');
    assert.equal((await call('/auth/reset-token/check')).status, 404);
    for (let i = 0; i < 5; i++)
      assert.equal(
        (
          await call(
            '/auth/recovery/minecraft',
            'POST',
            { username: `Missing_${i}_${suffix}` },
            undefined,
            { 'X-REP-Client-IP': '8.8.8.8' },
          )
        ).status,
        202,
      );
    for (let i = 0; i < 3; i++)
      assert.equal(
        (
          await call(
            '/auth/recovery/minecraft',
            'POST',
            { username: `Other_${suffix}` },
            undefined,
            { 'X-REP-Client-IP': '8.8.8.8' },
          )
        ).status,
        202,
      );
    const limited = await call(
      '/auth/recovery/minecraft',
      'POST',
      { username: `Other_${suffix}` },
      undefined,
      { 'X-REP-Client-IP': '8.8.8.8' },
    );
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await owner.execute('DELETE FROM integration_outbox WHERE origin_trace_id=?', [trace]);
    await owner.execute('DELETE FROM users WHERE username IN (?,?)', [name, name2]);
    await owner.query(
      "UPDATE integration_targets SET desired_revision=desired_revision+1 WHERE service='firewall'",
    );
    await Promise.all([pool.end(), owner.end()]);
  }
});
