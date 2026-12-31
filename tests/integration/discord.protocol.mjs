import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DiscordRest,
  DiscordProvisioner,
  initialOverwrites,
  auditCandidate,
  verifyInitial,
  marker,
  reason,
  snowflake,
} from '@rep/integrations';
const token = 'synthetic_test_token_not_a_credential',
  guild = '100000000000000001',
  bot = '100000000000000002',
  category = '100000000000000003',
  id = '100000000000000004',
  botRole = '100000000000000005';
const intent = { kind: 'text', nonce: '5a247f5c-f946-4c6e-8e87-0cd5996a2829' };
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers });
const signal = () => AbortSignal.timeout(5000);
test('fixed origin, no redirects, pre-send check, no POST retries', async () => {
  let calls = 0,
    checks = 0;
  const api = new DiscordRest(
    token,
    async (url, opts) => {
      calls++;
      assert.equal(url, 'https://discord.com/api/v10/guilds/' + guild + '/channels');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers.Authorization, 'Bot ' + token);
      assert.equal(opts.headers['X-Audit-Log-Reason'], encodeURIComponent(reason(intent)));
      assert.equal(checks, 1);
      throw new Error('synthetic transport failure');
    },
    0,
  );
  await assert.rejects(
    api.request(
      'POST',
      '/guilds/' + guild + '/channels',
      signal(),
      {},
      reason(intent),
      async () => {
        checks++;
      },
    ),
    { code: 'DISCORD_TRANSPORT' },
  );
  assert.equal(calls, 1);
  await assert.rejects(api.request('GET', '//example.com', signal()), {
    code: 'DISCORD_INVALID_PATH',
  });
  assert.equal(calls, 1);
});
test('rate limit retains long Retry-After and prevents next request', async () => {
  let calls = 0;
  const api = new DiscordRest(
    token,
    async () => {
      calls++;
      return json({ retry_after: 900.25, global: true }, 429, { 'Retry-After': '900.25' });
    },
    0,
  );
  await assert.rejects(api.request('GET', '/users/@me', signal()), {
    code: 'DISCORD_RATE_LIMIT',
    retrySeconds: 901,
  });
  await assert.rejects(api.request('GET', '/users/@me', signal()), { code: 'DISCORD_RATE_LIMIT' });
  assert.equal(calls, 1);
});
test('response bounds and validation', async () => {
  const api = new DiscordRest(token, async () => new Response('x'.repeat(4 * 1024 * 1024 + 1)), 0);
  await assert.rejects(api.request('GET', '/users/@me', signal()), {
    code: 'DISCORD_RESPONSE_INCOMPLETE',
  });
  assert.throws(() => snowflake('18446744073709551616'), { code: 'DISCORD_INVALID_ID' });
});
test('audit recovery requires exact actor, action, reason, unique candidate and safe readback', () => {
  const entry = { user_id: bot, action_type: 10, reason: reason(intent), target_id: id };
  assert.equal(
    auditCandidate(
      [
        { ...entry, user_id: guild },
        { ...entry, action_type: 30 },
        { ...entry, reason: 'wrong' },
      ],
      intent,
      bot,
    ),
    null,
  );
  assert.equal(auditCandidate([entry], intent, bot), id);
  assert.throws(() => auditCandidate([entry, entry], intent, bot), {
    code: 'DISCORD_AMBIGUOUS_INTENT',
  });
  assert.throws(() => auditCandidate(Array(100).fill(entry), intent, bot), {
    code: 'DISCORD_AUDIT_INCOMPLETE',
  });
  const channel = {
    id,
    name: marker(intent),
    guild_id: guild,
    parent_id: category,
    type: 0,
    permission_overwrites: initialOverwrites(guild, bot, 'text'),
  };
  assert.equal(verifyInitial(channel, intent, guild, category, bot, 2), id);
  for (const bad of [
    { ...channel, parent_id: guild },
    { ...channel, type: 2 },
    { ...channel, permission_overwrites: [] },
    {
      ...channel,
      permission_overwrites: [
        ...channel.permission_overwrites,
        { id, type: 0, allow: '1024', deny: '0' },
      ],
    },
  ])
    assert.throws(() => verifyInitial(bad, intent, guild, category, bot, 2), {
      code: 'DISCORD_INITIAL_MISMATCH',
    });
  const r = { ...intent, kind: 'role' },
    role = {
      id,
      name: marker(r),
      permissions: '0',
      managed: false,
      mentionable: false,
      hoist: false,
      position: 1,
    };
  assert.equal(verifyInitial(role, r, guild, category, bot, 2), id);
  assert.throws(() => verifyInitial({ ...role, permissions: '8' }, r, guild, category, bot, 2), {
    code: 'DISCORD_INITIAL_MISMATCH',
  });
});
test('full mock preflight, safe create and audit readback; wrong guild stops before POST', async () => {
  const perm = String(
    (1n << 10n) | (1n << 16n) | (1n << 20n) | (1n << 4n) | (1n << 28n) | (1n << 7n),
  );
  let posts = 0,
    wrong = false;
  const channel = {
    id,
    name: marker(intent),
    guild_id: guild,
    parent_id: category,
    type: 0,
    permission_overwrites: initialOverwrites(guild, bot, 'text'),
  };
  const api = new DiscordRest(
    token,
    async (url, opts) => {
      const path = url.replace('https://discord.com/api/v10', '');
      if (opts.method === 'POST') {
        posts++;
        assert.deepEqual(JSON.parse(opts.body), {
          name: marker(intent),
          type: 0,
          parent_id: category,
          permission_overwrites: channel.permission_overwrites,
        });
        return json(channel);
      }
      if (path === '/users/@me') return json({ id: bot, bot: true });
      if (path === '/users/@me/guilds?limit=2') return json([{ id: wrong ? id : guild }]);
      if (path === `/guilds/${guild}`) return json({ id: guild, owner_id: id });
      if (path === `/guilds/${guild}/roles`)
        return json([
          { id: guild, position: 0, permissions: '0' },
          { id: botRole, position: 2, permissions: perm },
        ]);
      if (path === `/guilds/${guild}/members/${bot}`)
        return json({ user: { id: bot }, roles: [botRole] });
      if (path === `/channels/${category}`)
        return json({ guild_id: guild, type: 4, permission_overwrites: [] });
      if (path === `/channels/${id}`) return json(channel);
      if (path.startsWith(`/guilds/${guild}/audit-logs?`))
        return json({
          audit_log_entries: [
            { reason: reason(intent), user_id: bot, action_type: 10, target_id: id },
          ],
        });
      throw new Error('Unexpected request');
    },
    0,
  );
  const boundary = { signal: signal(), beforeRead: async () => {}, beforeMutation: async () => {} };
  const provisioner = new DiscordProvisioner(api, guild, category, boundary);
  await provisioner.preflight();
  assert.equal(await provisioner.create(intent), id);
  await provisioner.verify(intent, id);
  assert.equal(await provisioner.recover(intent), id);
  assert.equal(posts, 1);
  wrong = true;
  const other = new DiscordProvisioner(api, guild, category, boundary);
  await assert.rejects(other.preflight(), { code: 'DISCORD_WRONG_GUILD' });
  await assert.rejects(other.create(intent), { code: 'DISCORD_PREFLIGHT_REQUIRED' });
  assert.equal(posts, 1);
});
test('role readback uses post-create hierarchy rather than stale bot position', async () => {
  const roleIntent = { ...intent, kind: 'role' },
    perm = String((1n << 10n) | (1n << 16n) | (1n << 20n) | (1n << 4n) | (1n << 28n) | (1n << 7n));
  let created = false;
  const role = {
    id,
    name: marker(roleIntent),
    permissions: '0',
    managed: false,
    mentionable: false,
    hoist: false,
    position: 1,
  };
  const api = new DiscordRest(
    token,
    async (url, opts) => {
      const path = url.replace('https://discord.com/api/v10', '');
      if (opts.method === 'POST') {
        assert.equal(path, `/guilds/${guild}/roles`);
        created = true;
        return json(role);
      }
      if (path === '/users/@me') return json({ id: bot, bot: true });
      if (path === '/users/@me/guilds?limit=2') return json([{ id: guild }]);
      if (path === `/guilds/${guild}`) return json({ id: guild, owner_id: category });
      if (path === `/guilds/${guild}/roles`)
        return json([
          { id: guild, position: 0, permissions: '0' },
          { id: botRole, position: created ? 2 : 1, permissions: perm },
          ...(created ? [role] : []),
        ]);
      if (path === `/guilds/${guild}/members/${bot}`)
        return json({ user: { id: bot }, roles: [botRole] });
      if (path === `/channels/${category}`)
        return json({ guild_id: guild, type: 4, permission_overwrites: [] });
      throw new Error('Unexpected request');
    },
    0,
  );
  const p = new DiscordProvisioner(api, guild, category, {
    signal: signal(),
    beforeRead: async () => {},
    beforeMutation: async () => {},
  });
  await p.preflight();
  assert.equal(await p.create(roleIntent), id);
  await p.verify(roleIntent, id);
});

test('successful exhausted bucket does not block other routes', async () => {
  const calls = [];
  const api = new DiscordRest(
    token,
    async (url) => {
      calls.push(url);
      return json({}, 200, {
        'X-RateLimit-Remaining': url.endsWith('/roles') ? '0' : '1',
        'X-RateLimit-Reset-After': '60',
        'X-RateLimit-Bucket': url.endsWith('/roles') ? 'roles' : 'other',
      });
    },
    0,
  );

  const roles = `/guilds/${guild}/roles`;

  await api.request('GET', roles, signal());
  await api.request('GET', '/users/@me', signal());
  await api.request('GET', `/guilds/${category}/roles`, signal());

  await assert.rejects(api.request('GET', roles, AbortSignal.timeout(50)), { name: 'AbortError' });

  assert.equal(calls.length, 3);
});

test('equal role positions are resolved by snowflake ID', () => {
  const roleIntent = { ...intent, kind: 'role' };
  const role = {
    id: '100000000000000006',
    name: marker(roleIntent),
    permissions: '0',
    managed: false,
    mentionable: false,
    hoist: false,
    position: 1,
  };

  // Equal position, but the nation role ranks lower.
  assert.equal(verifyInitial(role, roleIntent, guild, category, bot, 1, botRole), role.id);

  // Equal position, but the nation role ranks higher.
  assert.throws(
    () => verifyInitial({ ...role, id }, roleIntent, guild, category, bot, 1, botRole),
    { code: 'DISCORD_ROLE_HIERARCHY' },
  );

  // Strictly higher position.
  assert.throws(
    () => verifyInitial({ ...role, position: 2 }, roleIntent, guild, category, bot, 1, botRole),
    { code: 'DISCORD_ROLE_HIERARCHY' },
  );

  // Cannot manage the bot's own highest role.
  assert.throws(
    () => verifyInitial({ ...role, id: botRole }, roleIntent, guild, category, bot, 1, botRole),
    { code: 'DISCORD_ROLE_HIERARCHY' },
  );
});
