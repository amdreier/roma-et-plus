// All writes are confined to the synthetic Phase 2/3 database. No external network calls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { loadSecret, traceStorage } from '@rep/common';
import { loadDatabaseConfig, createDatabasePool, openDatabaseConnection } from '@rep/database';
import { createMockIntegrations } from '@rep/integrations';
import { AuthService, newToken, tokenDigest } from '../../apps/backend/dist/auth/service.js';
import { createAuthBackend } from '../../apps/backend/dist/auth/app.js';
import { DomainService } from '../../apps/backend/dist/domain/service.js';
import { mountDomainRoutes } from '../../apps/backend/dist/domain/routes.js';
const config = loadDatabaseConfig();
if (
  process.env.REP_MODE !== 'test' ||
  config.host !== 'mysql' ||
  config.port !== 3306 ||
  config.database !== 'repphase2test' ||
  config.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab database');
const backendConfig = loadDatabaseConfig({
  ...process.env,
  REP_DB_USER: 'rep_backend',
  REP_DB_PASSWORD: process.env.PHASE2_BACKEND_PASSWORD,
});
const secret = loadSecret('REP_FRONTEND_SECRET'),
  pepper = Buffer.from(loadSecret('REP_PASSWORD_PEPPER'), 'hex');
const prefix = `d${randomBytes(6).toString('hex')}`;
const trace = randomBytes(16),
  uuid = randomUUID();
const ctx = { traceId: trace.toString('hex'), spanId: '0123456789abcdef', requestId: randomUUID() };
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const asTrace = (work) => traceStorage.run(ctx, work);
const code = (expected) => (e) => e.code === expected;

test(
  'Phase 4 nation invariants, identity lifecycle and real HTTP authorization',
  { timeout: 180000 },
  async () => {
    const owner = await openDatabaseConnection(config);
    const pool = createDatabasePool(backendConfig);
    const users = [];
    let server;
    try {
      // Synthetic authenticated users: Phase 3 separately verifies password/session issuance.
      for (let i = 0; i < 6; i++) {
        const username = `${prefix}u${i}`;
        const [r] = await owner.execute('INSERT INTO users(username,password_hash) VALUES (?,?)', [
          username,
          'synthetic-not-a-valid-verifier',
        ]);
        const raw = newToken();
        users.push({ id: r.insertId, username, raw });
        await owner.execute(
          'INSERT INTO sessions(token_hash,user_id,auth_version,expires_at) VALUES (?,?,0,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 24 HOUR))',
          [tokenDigest(raw), r.insertId],
        );
      }
      const [a, b, c, d, e, f] = users;
      let resolveOnline = async () => ({ uuid, username: 'LabPlayer' });
      const deliveries = [];
      const domain = new DomainService(pool, {
        resolveOnline: (...args) => resolveOnline(...args),
        async deliver(id, token) {
          assert.equal(id, uuid);
          deliveries.push(token);
          return 'accepted';
        },
      });
      const auth = await AuthService.create(pool, pepper);
      const { app } = createAuthBackend({
        release: '0.1.0',
        frontendSecret: secret,
        auth,
        minecraft: createMockIntegrations().minecraft,
        mount: (app) => mountDomainRoutes(app, domain),
      });
      server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const url = `http://127.0.0.1:${server.address().port}`;
      const call = async (path, method = 'GET', body, actor, extra = {}) => {
        const r = await fetch(url + path, {
          method,
          headers: {
            Authorization: `Bearer ${secret}`,
            'X-REP-API-Version': '1',
            'X-REP-Client-Version': '0.1.0',
            traceparent: `00-${ctx.traceId}-${ctx.spanId}-00`,
            ...(actor ? { 'X-REP-Session': actor.raw } : {}),
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...extra,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: r.status, body: r.status === 204 ? undefined : await r.json() };
      };
      const spec = (suffix, inviteOnly = true) => ({
        identifier: `${prefix}${suffix}`,
        color: 'dark_red',
        inviteOnly,
      });
      assert.equal(
        (await call('/nations', 'GET', undefined, undefined, { Authorization: 'Bearer wrong' }))
          .status,
        401,
      );
      assert.equal(
        (await call('/nations', 'GET', undefined, undefined, { 'X-REP-API-Version': '2' })).status,
        400,
      );
      assert.equal((await call('/nations', 'POST', spec('a'))).status, 401);
      assert.equal((await call('/nations', 'POST', { ...spec('a'), userId: b.id }, a)).status, 400);
      assert.equal((await call('/nations/0')).status, 400);
      assert.equal((await call('/nations?limit=51')).status, 400);
      const created = await call('/nations', 'POST', spec('a'), a);
      assert.equal(created.status, 201);
      const n = created.body.data.id;
      const other = await call('/nations', 'POST', spec('b'), b);
      assert.equal(other.status, 201);
      const m = other.body.data.id;
      assert.equal((await call('/nations', 'POST', spec('a'), c)).status, 409);
      const duplicate = await call(
        '/nations',
        'POST',
        { ...spec('duplicate'), displayName: ' ' + spec('a').identifier.toUpperCase() + ' ' },
        c,
      );
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.error.code, 'NATION_NAME_EXISTS');
      assert.equal(
        (await call(`/nations/${m}`, 'PATCH', { displayName: spec('a').identifier }, b)).body.error
          .code,
        'NATION_NAME_EXISTS',
      );
      const ownFirst = await call('/nations?limit=1', 'GET', undefined, b);
      assert.equal(ownFirst.body.data[0].id, m);
      assert.equal(ownFirst.body.meta.hasMore, true);
      const nameRace = await Promise.all([
        call('/nations', 'POST', { ...spec('racec'), displayName: prefix + ' É' }, c),
        call('/nations', 'POST', { ...spec('raced'), displayName: prefix + ' é' }, d),
      ]);
      assert.deepEqual(nameRace.map((r) => r.status).sort(), [201, 409]);
      const nameWinner = nameRace[0].status === 201 ? c : d;
      const nameNation = nameRace.find((r) => r.status === 201).body.data.id;
      assert.equal(
        (await call(`/nations/${nameNation}`, 'DELETE', undefined, nameWinner)).status,
        204,
      );
      assert.equal(
        (await call(`/nations/${n}`, 'PATCH', { identifier: 'renamed' }, a)).status,
        400,
      );
      assert.equal((await call(`/nations/${n}`, 'PATCH', { color: 'red' }, b)).status, 403);
      assert.equal((await call(`/nations/${n}/leader`, 'PUT', { userId: b.id }, a)).status, 409);
      assert.equal(
        (await call(`/nations/${n}/members/${a.id}`, 'DELETE', { uid: b.id }, a)).status,
        400,
      );
      assert.equal(
        (await call(`/nations/${n}/members/${a.id}`, 'DELETE', undefined, a)).status,
        409,
      );
      assert.equal((await call(`/nations/${n}/members`, 'POST', {}, c)).status, 409);
      assert.equal((await call(`/nations/${n}/requests/me`, 'PUT', {}, c)).status, 200);
      assert.equal((await call(`/nations/${n}`)).body.data.requests.length, 0);
      assert.deepEqual(
        (await call(`/nations/${n}`, 'GET', undefined, c)).body.data.requests.map((x) => x.id),
        [c.id],
      );
      assert.deepEqual(
        (await call(`/nations/${n}`, 'GET', undefined, a)).body.data.requests.map((x) => x.id),
        [c.id],
      );
      assert.equal((await call(`/nations/${n}`, 'GET', undefined, b)).body.data.requests.length, 0);
      assert.equal((await call(`/nations/${m}/requests/me`, 'PUT', {}, c)).status, 200);
      assert.equal(
        (await call(`/nations/${n}/requests/${c.id}/accept`, 'POST', {}, a)).status,
        409,
      );
      assert.equal(
        (await call(`/nations/${m}/requests/${c.id}`, 'DELETE', undefined, a)).status,
        403,
      );
      assert.equal(
        (await call(`/nations/${m}/requests/${c.id}`, 'DELETE', undefined, c)).status,
        204,
      );
      assert.equal((await call(`/nations/${n}/requests/me`, 'PUT', {}, c)).status, 200);
      assert.equal((await call(`/nations/${n}/requests/me`, 'PUT', {}, d)).status, 200);
      // Open versus a concurrent application: either request is accepted on opening or rejected as already open.
      const race = await Promise.all([
        call(`/nations/${n}`, 'PATCH', { inviteOnly: false, displayName: prefix + ' Nation A' }, a),
        call(`/nations/${n}/requests/me`, 'PUT', {}, e),
      ]);
      assert.equal(race[0].status, 200);
      assert.ok([200, 409].includes(race[1].status));
      let detail = (await call(`/nations/${n}`)).body.data;
      assert.equal(detail.inviteOnly, false);
      assert.ok(detail.members.some((x) => x.id === c.id));
      assert.ok(detail.members.some((x) => x.id === d.id));
      assert.equal(
        detail.members.some((x) => x.id === e.id),
        race[1].status === 200,
      );
      const [[pending]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM nation_join_requests WHERE nation_id=?',
        [n],
      );
      assert.equal(Number(pending.n), 0);
      assert.equal((await call(`/nations/${n}/requests/me`, 'PUT', {}, f)).status, 409);
      // State leader departure clears both references, then leadership can be transferred.
      const [state] = await owner.execute(
        'INSERT INTO states(nation_id,identifier,leader_id) VALUES (?,?,?)',
        [n, 'labstate', c.id],
      );
      await owner.execute('UPDATE users SET state_id=? WHERE id=?', [state.insertId, c.id]);
      assert.equal(
        (await call(`/nations/${n}/members/${c.id}`, 'DELETE', undefined, b)).status,
        403,
      );
      assert.equal(
        (await call(`/nations/${n}/members/${c.id}`, 'DELETE', undefined, a)).status,
        204,
      );
      const [[left]] = await owner.execute('SELECT nation_id,state_id FROM users WHERE id=?', [
        c.id,
      ]);
      assert.deepEqual(left, { nation_id: null, state_id: null });
      const [[stateAfter]] = await owner.execute('SELECT leader_id FROM states WHERE id=?', [
        state.insertId,
      ]);
      assert.equal(stateAfter.leader_id, null);
      assert.equal((await call(`/nations/${n}/leader`, 'PUT', { userId: d.id }, a)).status, 200);
      assert.equal(
        (await call(`/nations/${n}/members/${a.id}`, 'DELETE', undefined, a)).status,
        204,
      );
      // Concurrent create vs join of one user: only one membership possible.
      const membershipRace = await Promise.all([
        call('/nations', 'POST', spec('c', false), c),
        call(`/nations/${n}/members`, 'POST', {}, c),
      ]);
      assert.equal(membershipRace.filter((r) => [200, 201].includes(r.status)).length, 1);
      assert.ok(membershipRace.some((r) => r.status === 409));
      // Accept/cancel race, neither operation can apply a stale request after the other commits.
      assert.equal((await call(`/nations/${m}/requests/me`, 'PUT', {}, a)).status, 200);
      const acceptRace = await Promise.all([
        call(`/nations/${m}/requests/${a.id}/accept`, 'POST', {}, b),
        call(`/nations/${m}/requests/${a.id}`, 'DELETE', undefined, a),
      ]);
      assert.equal(acceptRace.filter((r) => [200, 204].includes(r.status)).length, 1);
      // Enqueue fails after domain writes: transaction rollback leaves no nation or resource.
      const [beforeRollback] = await owner.query(
        'SELECT service,desired_revision FROM integration_targets ORDER BY service',
      );
      const [[beforeJobs]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM integration_outbox WHERE origin_trace_id=?',
        [trace],
      );
      const zeroCtx = { ...ctx, traceId: '0'.repeat(32) };
      await assert.rejects(
        traceStorage.run(zeroCtx, () => domain.create(f.raw, spec('rollback', false))),
        /Invalid origin trace ID/,
      );
      const [[rolled]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM nations WHERE identifier=?',
        [spec('rollback').identifier],
      );
      assert.equal(Number(rolled.n), 0);
      const [[rollbackUser]] = await owner.execute('SELECT nation_id FROM users WHERE id=?', [
        f.id,
      ]);
      assert.equal(rollbackUser.nation_id, null);
      const [afterRollback] = await owner.query(
        'SELECT service,desired_revision FROM integration_targets ORDER BY service',
      );
      assert.deepEqual(afterRollback, beforeRollback);
      const [[afterJobs]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM integration_outbox WHERE origin_trace_id=?',
        [trace],
      );
      assert.deepEqual(afterJobs, beforeJobs);
      // Delete with members/state/pending request; historical Discord ownership survives, recreate gets a new ID.
      assert.equal((await call(`/nations/${n}`, 'PATCH', { inviteOnly: true }, d)).status, 200);
      assert.equal((await call(`/nations/${n}/requests/me`, 'PUT', {}, f)).status, 200);
      assert.equal((await call(`/nations/${n}`, 'DELETE', undefined, d)).status, 204);
      assert.equal((await call(`/nations/${n}`)).status, 404);
      const [[retiring]] = await owner.execute(
        'SELECT phase FROM discord_nation_resources WHERE nation_id=?',
        [n],
      );
      assert.equal(retiring.phase, 'retiring');
      const [[stateGone]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM states WHERE nation_id=?',
        [n],
      );
      assert.equal(Number(stateGone.n), 0);
      const [[requestGone]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM nation_join_requests WHERE nation_id=?',
        [n],
      );
      assert.equal(Number(requestGone.n), 0);
      const recreated = await call('/nations', 'POST', spec('a', false), d);
      assert.equal(recreated.status, 201);
      assert.notEqual(recreated.body.data.id, n);
      // Discord capability works after ordinary logout, while wrong caller name fails and unique snowflake prevents theft.
      const discord = (
        await call('/me/discord/challenge', 'POST', { discordUsername: 'lab.member' }, a)
      ).body.data;
      assert.equal((await call('/auth/logout', 'POST', {}, a)).status, 204);
      const discordId = (BigInt('0x' + randomBytes(8).toString('hex')) || 1n).toString();
      await assert.rejects(
        asTrace(() => domain.confirmDiscord(a.username, discordId, 'wrong.name', discord.token)),
        code('TOKEN_INVALID'),
      );
      await asTrace(() =>
        domain.confirmDiscord(a.username, discordId, 'lab.member', discord.token),
      );
      await assert.rejects(
        asTrace(() => domain.confirmDiscord(a.username, discordId, 'lab.member', discord.token)),
        code('TOKEN_INVALID'),
      );
      const second = await asTrace(() => domain.discordChallenge(b.raw, 'lab.member'));
      await assert.rejects(
        asTrace(() => domain.confirmDiscord(b.username, discordId, 'lab.member', second.token)),
        code('DOMAIN_CONFLICT'),
      );
      assert.equal((await call('/me/discord', 'DELETE', undefined, a)).status, 401);
      // Minecraft: old challenge invalidated by newer issuance, wrong website owner cannot consume, simultaneous UUID claims.
      const old = await call(
        '/me/minecraft/challenge',
        'POST',
        { minecraftUsername: 'LabPlayer' },
        b,
      );
      assert.equal(old.status, 202);
      assert.deepEqual(old.body.data, { accepted: true });
      const oldToken = deliveries.at(-1);
      assert.equal(
        (await call('/me/minecraft/challenge', 'POST', { minecraftUsername: 'LabPlayer' }, b))
          .status,
        202,
      );
      const tokenB = deliveries.at(-1);
      await assert.rejects(
        asTrace(() => domain.confirmMinecraft(b.raw, oldToken)),
        code('TOKEN_INVALID'),
      );
      assert.equal(
        (await call('/me/minecraft/challenge', 'POST', { minecraftUsername: 'LabPlayer' }, c))
          .status,
        202,
      );
      const tokenC = deliveries.at(-1);
      assert.equal((await call('/me/minecraft/confirm', 'POST', { token: tokenB }, c)).status, 422);
      const identityRace = await Promise.all([
        call('/me/minecraft/confirm', 'POST', { token: tokenB }, b),
        call('/me/minecraft/confirm', 'POST', { token: tokenC }, c),
      ]);
      assert.deepEqual(identityRace.map((x) => x.status).sort(), [200, 409]);
      const winner = identityRace[0].status === 200 ? b : c;
      const [[link]] = await owner.execute(
        "SELECT user_id,username FROM minecraft_accounts WHERE uuid=UNHEX(REPLACE(?,'-',''))",
        [uuid],
      );
      assert.equal(link.user_id, winner.id);
      const [[rev]] = await owner.execute(
        'SELECT identity_revision,auth_version FROM users WHERE id=?',
        [winner.id],
      );
      await owner.execute(
        "INSERT INTO password_reset_tokens(user_id,token_hash,source,auth_version,identity_revision,expires_at) VALUES (?,?,'operator',?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE))",
        [winner.id, randomBytes(32), rev.auth_version, rev.identity_revision],
      );
      assert.equal((await call('/me/minecraft', 'DELETE', undefined, winner)).status, 204);
      const [[afterUnlink]] = await owner.execute(
        'SELECT identity_revision FROM users WHERE id=?',
        [winner.id],
      );
      assert.equal(BigInt(afterUnlink.identity_revision), BigInt(rev.identity_revision) + 1n);
      assert.equal((await call('/me/minecraft', 'DELETE', undefined, winner)).status, 204);
      const [[unchanged]] = await owner.execute('SELECT identity_revision FROM users WHERE id=?', [
        winner.id,
      ]);
      assert.equal(unchanged.identity_revision, afterUnlink.identity_revision);
      const [[noReset]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id=?',
        [winner.id],
      );
      assert.equal(Number(noReset.n), 0);
      // Cancellation and expiry of verification capabilities.
      const cancelled = await domain.discordChallenge(f.raw, 'cancel.me');
      await domain.cancel(f.raw, 'discord');
      await assert.rejects(
        domain.confirmDiscord(f.username, discordId, 'cancel.me', cancelled.token),
        code('TOKEN_INVALID'),
      );
      const expired = await domain.discordChallenge(f.raw, 'expire.me');
      await owner.execute(
        'UPDATE discord_verification_tokens SET created_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 2 HOUR),expires_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 HOUR) WHERE user_id=?',
        [f.id],
      );
      await assert.rejects(
        domain.confirmDiscord(f.username, discordId, 'expire.me', expired.token),
        code('TOKEN_INVALID'),
      );
      // Discord claims race under membership mutex; one wins, the other cannot transfer the identity.
      const newDiscordId = (BigInt('0x' + randomBytes(8).toString('hex')) || 1n).toString();
      const td = await domain.discordChallenge(d.raw, 'race.member'),
        te = await domain.discordChallenge(e.raw, 'race.member');
      const claims = await Promise.allSettled([
        asTrace(() => domain.confirmDiscord(d.username, newDiscordId, 'race.member', td.token)),
        asTrace(() => domain.confirmDiscord(e.username, newDiscordId, 'race.member', te.token)),
      ]);
      assert.equal(claims.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(
        claims.filter((r) => r.status === 'rejected' && r.reason.code === 'DOMAIN_CONFLICT').length,
        1,
      );
      const dcWinner = claims[0].status === 'fulfilled' ? d : e;
      assert.equal((await call('/me/discord', 'DELETE', undefined, dcWinner)).status, 204);
      // A different identity link changes the observed revision while Minecraft resolution is outstanding.
      const tc = await domain.discordChallenge(f.raw, 'new.member');
      const identityEntered = deferred(),
        identityResume = deferred();
      resolveOnline = async () => {
        identityEntered.resolve();
        await identityResume.promise;
        return { uuid, username: 'LabPlayer' };
      };
      const beforeIdentity = deliveries.length;
      const staleLink = asTrace(() => domain.minecraftChallenge(f.raw, 'LabPlayer'));
      const staleRejected = assert.rejects(staleLink, code('DOMAIN_CONFLICT'));
      await identityEntered.promise;
      try {
        await asTrace(() =>
          domain.confirmDiscord(f.username, newDiscordId, 'new.member', tc.token),
        );
      } finally {
        identityResume.resolve();
      }
      await staleRejected;
      assert.equal(deliveries.length, beforeIdentity);
      // Logout during external lookup: no newly issued challenge and no private delivery.
      const entered = deferred(),
        resume = deferred();
      resolveOnline = async () => {
        entered.resolve();
        await resume.promise;
        return { uuid, username: 'LabPlayer' };
      };
      const beforeDelivery = deliveries.length;
      const pendingLink = asTrace(() => domain.minecraftChallenge(f.raw, 'LabPlayer'));
      const rejected = assert.rejects(pendingLink, code('SESSION_INVALID'));
      await entered.promise;
      try {
        await auth.logout(f.raw);
      } finally {
        resume.resolve();
      }
      await rejected;
      assert.equal(deliveries.length, beforeDelivery);
      assert.equal((await call('/me/sync', 'GET', undefined, d)).status, 200);
      const roster = (await call('/nations?limit=1')).body;
      assert.ok(roster.data.length <= 1);
      assert.equal(roster.meta.limit, 1);
      assert.equal((await call('/bot/verify', 'POST', {}, d)).status, 404);
      const [[jobs]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM integration_outbox WHERE origin_trace_id=?',
        [trace],
      );
      assert.ok(Number(jobs.n) > 0);
      detail = (await call(`/nations/${recreated.body.data.id}`)).body.data;
      assert.ok(
        detail.members.every(
          (x) => !('uuid' in x) && !('discordId' in x) && !('password_hash' in x),
        ),
      );
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      // No broad deletes: identify only this run's synthetic identifier prefix / user IDs.
      const [resources] = await owner.execute(
        'SELECT nation_id FROM discord_nation_resources WHERE LEFT(identifier,?)=?',
        [prefix.length, prefix],
      );
      for (const { nation_id: id } of resources) {
        await owner.execute('UPDATE states SET leader_id=NULL WHERE nation_id=?', [id]);
        await owner.execute('UPDATE users SET state_id=NULL,nation_id=NULL WHERE nation_id=?', [
          id,
        ]);
        await owner.execute('DELETE FROM states WHERE nation_id=?', [id]);
        await owner.execute('DELETE FROM nation_join_requests WHERE nation_id=?', [id]);
        await owner.execute('DELETE FROM nations WHERE id=?', [id]);
        await owner.execute('DELETE FROM discord_resource_intents WHERE nation_id=?', [id]);
        await owner.execute('DELETE FROM discord_nation_resources WHERE nation_id=?', [id]);
      }
      for (const u of users) await owner.execute('DELETE FROM users WHERE id=?', [u.id]);
      await owner.execute('DELETE FROM integration_outbox WHERE origin_trace_id=?', [trace]);
      await Promise.all([pool.end(), owner.end()]);
    }
  },
);
