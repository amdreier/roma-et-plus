import { ensureUniqueDisplayName } from './nation-name.js';
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { ApiError, newTrace, traceStorage } from '@rep/common';
import {
  consistentSnapshot,
  transaction,
  lockMutex,
  lockUsers,
  enqueueReconciliation,
  databaseErrorCode,
  uuidToBinary,
  sqlUtcToIso,
} from '@rep/database';
import type { NationCreate, NationUpdate } from '@rep/contracts';
import {
  nationCreateSchema,
  nationUpdateSchema,
  minecraftUsernameSchema,
  discordUsernameSchema,
  discordIdSchema,
} from '@rep/contracts';
import { newToken, tokenDigest, validUsername } from '../auth/service.js';

interface User extends RowDataPacket {
  id: number;
  username: string;
  nation_id: number | null;
  state_id: number | null;
  auth_version: number;
  identity_revision: string;
}
interface Session extends RowDataPacket {
  user_id: number;
  auth_version: number;
}
interface Nation extends RowDataPacket {
  id: number;
  identifier: string;
  display_name: string | null;
  color: string;
  invite_only: number;
  leader_id: number;
}
interface Applicant extends RowDataPacket {
  user_id: number;
  nation_id: number;
}
interface Challenge extends RowDataPacket {
  user_id: number;
  auth_version: number;
  identity_revision: string;
  expected_username: string;
  expected_uuid?: Buffer;
}
interface Target extends RowDataPacket {
  service: 'minecraft' | 'discord' | 'firewall';
  mode: 'disabled' | 'observe' | 'managed';
  desired_revision: string;
  applied_revision: string | null;
  observed_at: string | null;
  last_error_code: string | null;
  pending: number;
}
const fail = (status: number, code: string, message: string): never => {
  throw new ApiError(status, code, message);
};
const forbidden = () => fail(403, 'FORBIDDEN', 'Action not permitted.');
const conflict = () => fail(409, 'DOMAIN_CONFLICT', 'Current state does not permit this action.');
const invalidSession = () => fail(401, 'SESSION_INVALID', 'Sign in required.');
const invalidToken = () => fail(422, 'TOKEN_INVALID', 'Invalid or expired token.');
const missing = () => fail(404, 'NOT_FOUND', 'Not found.');
const trace = () => Buffer.from((traceStorage.getStore() ?? newTrace()).traceId, 'hex');
const validVersions = (
  a: { auth_version: number; identity_revision: string },
  b: { auth_version: number; identity_revision: string },
) => a.auth_version === b.auth_version && a.identity_revision === b.identity_revision;
async function one<T extends RowDataPacket>(
  c: PoolConnection,
  sql: string,
  params: (string | number | Buffer | null)[] = [],
): Promise<T | undefined> {
  const [rows] = await c.execute<T[]>(sql, params);
  return rows[0];
}
async function user(c: PoolConnection, id: number): Promise<User | undefined> {
  return one<User>(
    c,
    'SELECT id,username,nation_id,state_id,auth_version,identity_revision FROM users WHERE id=?',
    [id],
  );
}
async function session(c: PoolConnection, digest: Buffer): Promise<Session | undefined> {
  return one<Session>(
    c,
    'SELECT user_id,auth_version FROM sessions WHERE token_hash=? AND expires_at>UTC_TIMESTAMP(6)',
    [digest],
  );
}
async function nation(c: PoolConnection, id: number): Promise<Nation> {
  return (
    (await one<Nation>(
      c,
      'SELECT id,identifier,display_name,color,invite_only,leader_id FROM nations WHERE id=?',
      [id],
    )) ?? missing()
  );
}
function leader(n: Nation, actor: User) {
  if (n.leader_id !== actor.id || actor.nation_id !== n.id) forbidden();
}
function unaffiliated(u: User) {
  if (u.nation_id !== null) conflict();
}
async function request(c: PoolConnection, id: number) {
  return one<Applicant>(c, 'SELECT user_id,nation_id FROM nation_join_requests WHERE user_id=?', [
    id,
  ]);
}
async function clearRequest(c: PoolConnection, id: number) {
  await c.execute('DELETE FROM nation_join_requests WHERE user_id=?', [id]);
}
async function assign(c: PoolConnection, id: number, nationId: number) {
  await c.execute(
    'UPDATE users SET nation_id=?,state_id=NULL,updated_at=UTC_TIMESTAMP(6) WHERE id=?',
    [nationId, id],
  );
  await clearRequest(c, id);
}
async function depart(c: PoolConnection, id: number) {
  await c.execute(
    'UPDATE states SET leader_id=NULL,updated_at=UTC_TIMESTAMP(6) WHERE leader_id=?',
    [id],
  );
  await c.execute(
    'UPDATE users SET nation_id=NULL,state_id=NULL,updated_at=UTC_TIMESTAMP(6) WHERE id=?',
    [id],
  );
  await clearRequest(c, id);
}
async function both(c: PoolConnection) {
  const id = trace();
  await enqueueReconciliation(c, 'discord', true, id);
  await enqueueReconciliation(c, 'minecraft', true, id);
}
async function identityChanged(c: PoolConnection, id: number, service: 'minecraft' | 'discord') {
  await c.execute(
    'UPDATE users SET identity_revision=identity_revision+1,updated_at=UTC_TIMESTAMP(6) WHERE id=?',
    [id],
  );
  await c.execute('DELETE FROM password_reset_tokens WHERE user_id=?', [id]);
  await c.execute('DELETE FROM minecraft_verification_tokens WHERE user_id=?', [id]);
  await c.execute('DELETE FROM discord_verification_tokens WHERE user_id=?', [id]);
  await enqueueReconciliation(c, service, true, trace());
}
const challengeTables = {
  minecraft: 'minecraft_verification_tokens',
  discord: 'discord_verification_tokens',
} as const;
const accountTables = { minecraft: 'minecraft_accounts', discord: 'discord_accounts' } as const;
type IdentityKind = keyof typeof challengeTables;
async function ensureUnlinked(c: PoolConnection, id: number, kind: IdentityKind) {
  if (await one(c, `SELECT user_id FROM ${accountTables[kind]} WHERE user_id=?`, [id])) conflict();
}
async function targetStatus(c: PoolConnection) {
  const [rows] = await c.query<
    Target[]
  >(`SELECT service,mode,desired_revision,applied_revision,observed_at,last_error_code,
    EXISTS(SELECT 1 FROM integration_outbox o WHERE o.service=t.service AND o.state IN ('pending','running','blocked')) AS pending
    FROM integration_targets t ORDER BY service`);
  return rows.map((r) => ({
    service: r.service,
    mode: r.mode,
    desiredRevision: r.desired_revision,
    appliedRevision: r.applied_revision,
    observedAt: r.observed_at === null ? null : sqlUtcToIso(r.observed_at),
    scope: 'global' as const,
    status:
      r.mode === 'disabled'
        ? 'disabled'
        : r.mode === 'observe'
          ? 'observe'
          : r.last_error_code
            ? 'degraded'
            : Number(r.pending) > 0 || r.applied_revision !== r.desired_revision
              ? 'pending'
              : 'unknown',
  }));
}
async function readNation(
  c: PoolConnection,
  n: Nation,
  sync: Awaited<ReturnType<typeof targetStatus>>,
) {
  const [members] = await c.execute<RowDataPacket[]>(
    `SELECT u.id,u.username,m.username AS minecraftUsername,d.username AS discordUsername
    FROM users u LEFT JOIN minecraft_accounts m ON m.user_id=u.id LEFT JOIN discord_accounts d ON d.user_id=u.id WHERE u.nation_id=? ORDER BY u.id`,
    [n.id],
  );
  return {
    id: n.id,
    identifier: n.identifier,
    displayName: n.display_name ?? n.identifier,
    color: n.color,
    inviteOnly: n.invite_only === 1,
    leaderId: n.leader_id,
    members: members.map((m) => ({
      id: m.id,
      username: m.username,
      minecraftUsername: m.minecraftUsername,
      discordUsername: m.discordUsername,
    })),
    sync: {
      minecraft: sync.find((s) => s.service === 'minecraft')?.status ?? 'unknown',
      discord: sync.find((s) => s.service === 'discord')?.status ?? 'unknown',
    },
  };
}

export interface MinecraftLinkPort {
  resolveOnline(
    username: string,
    signal: AbortSignal,
  ): Promise<{ uuid: string; username: string } | null>;
  deliver(
    uuid: string,
    token: string,
    signal: AbortSignal,
  ): Promise<'accepted' | 'unavailable' | 'uncertain'>;
}
const disabledLink: MinecraftLinkPort = {
  async resolveOnline() {
    return null;
  },
  async deliver() {
    return 'unavailable';
  },
};
async function bounded<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Link deadline'));
        }, 5000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class DomainService {
  constructor(
    private readonly pool: Pool,
    private readonly link: MinecraftLinkPort = disabledLink,
  ) {}
  /** Lock membership first, then actor and every affected user in ascending order. No remote I/O. */
  private async mutate<T>(
    raw: string | undefined,
    affected: (c: PoolConnection, actor: User) => Promise<number[]>,
    work: (c: PoolConnection, actor: User) => Promise<T>,
  ): Promise<T> {
    const digest = tokenDigest(raw) ?? invalidSession();
    try {
      return await transaction(this.pool, async (c) => {
        await lockMutex(c, 'membership');
        const observed = (await session(c, digest)) ?? invalidSession();
        const initial = (await user(c, observed.user_id)) ?? invalidSession();
        if (initial.auth_version !== observed.auth_version) invalidSession();
        const ids = await affected(c, initial);
        // The membership mutex excludes domain deletion; auth may change while awaiting locks.
        for (const id of ids) if (!(await user(c, id))) missing();
        await lockUsers(c, [initial.id, ...ids]);
        const current = (await user(c, initial.id)) ?? invalidSession();
        const live = (await session(c, digest)) ?? invalidSession();
        if (live.user_id !== current.id || live.auth_version !== current.auth_version)
          invalidSession();
        return work(c, current);
      });
    } catch (e) {
      if (databaseErrorCode(e) === 'ER_DUP_ENTRY') conflict();
      throw e;
    }
  }
  async actorId(raw: string | undefined) {
    const digest = tokenDigest(raw) ?? invalidSession();
    return consistentSnapshot(this.pool, async (c) => {
      const observed = (await session(c, digest)) ?? invalidSession();
      const a = (await user(c, observed.user_id)) ?? invalidSession();
      if (a.auth_version !== observed.auth_version) invalidSession();
      return a.id;
    });
  }
  async list(page: number, limit: number, raw?: string) {
    return consistentSnapshot(this.pool, async (c) => {
      const digest = tokenDigest(raw);
      const observed = digest ? await session(c, digest) : undefined;
      const viewer = observed ? await user(c, observed.user_id) : undefined;
      const ownNation =
        viewer && observed && viewer.auth_version === observed.auth_version
          ? viewer.nation_id
          : null;
      const [rows] = await c.query<Nation[]>(
        'SELECT id,identifier,display_name,color,invite_only,leader_id FROM nations ORDER BY (id <=> ?) DESC,id LIMIT ? OFFSET ?',
        [ownNation, limit + 1, (page - 1) * limit],
      );
      const sync = await targetStatus(c);
      const data = [];
      for (const n of rows.slice(0, limit)) data.push(await readNation(c, n, sync));
      return { data, meta: { page, limit, hasMore: rows.length > limit } };
    });
  }
  async detail(id: number, raw?: string) {
    return consistentSnapshot(this.pool, async (c) => {
      const n = await nation(c, id);
      const digest = tokenDigest(raw);
      const observed = digest ? await session(c, digest) : undefined;
      const viewer = observed ? await user(c, observed.user_id) : undefined;
      const viewerId =
        viewer && observed && viewer.auth_version === observed.auth_version ? viewer.id : 0;
      const [requests] = await c.execute<RowDataPacket[]>(
        `SELECT u.id,u.username FROM nation_join_requests r JOIN users u ON u.id=r.user_id WHERE r.nation_id=? AND (?= ? OR r.user_id=?) ORDER BY u.id`,
        [id, viewerId, n.leader_id, viewerId],
      );
      return {
        ...(await readNation(c, n, await targetStatus(c))),
        requests: requests.map((r) => ({ id: r.id, username: r.username })),
      };
    });
  }
  async create(raw: string | undefined, input: NationCreate) {
    const v = nationCreateSchema.parse(input);
    return this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        unaffiliated(a);
        await ensureUniqueDisplayName(c, v.displayName ?? v.identifier);
        const [r] = await c.execute<ResultSetHeader>(
          'INSERT INTO nations(identifier,display_name,color,invite_only,leader_id) VALUES (?,?,?,?,?)',
          [v.identifier, v.displayName ?? null, v.color, Number(v.inviteOnly), a.id],
        );
        await assign(c, a.id, r.insertId);
        await c.execute(
          "INSERT INTO discord_nation_resources(nation_id,identifier,phase) VALUES (?,?,'provisioning')",
          [r.insertId, v.identifier],
        );
        await both(c);
        return readNation(c, await nation(c, r.insertId), await targetStatus(c));
      },
    );
  }
  async update(raw: string | undefined, id: number, input: NationUpdate) {
    const v = nationUpdateSchema.parse(input);
    return this.mutate(
      raw,
      async (c, a) => {
        const n = await nation(c, id);
        leader(n, a);
        if (v.inviteOnly !== false || n.invite_only === 0) return [];
        const [rows] = await c.execute<Applicant[]>(
          'SELECT user_id,nation_id FROM nation_join_requests WHERE nation_id=?',
          [id],
        );
        return rows.map((r) => r.user_id);
      },
      async (c, a) => {
        const n = await nation(c, id);
        leader(n, a);
        const display = v.displayName === undefined ? n.display_name : v.displayName;
        const color = v.color ?? n.color;
        const invite = v.inviteOnly === undefined ? n.invite_only : Number(v.inviteOnly);
        if (display !== n.display_name)
          await ensureUniqueDisplayName(c, display ?? n.identifier, id);
        let changed = display !== n.display_name || color !== n.color;
        if (n.invite_only === 1 && invite === 0) {
          const [rows] = await c.execute<Applicant[]>(
            'SELECT user_id,nation_id FROM nation_join_requests WHERE nation_id=? ORDER BY user_id',
            [id],
          );
          for (const r of rows) {
            const applicant = await user(c, r.user_id);
            if (applicant && applicant.nation_id === null) {
              await assign(c, applicant.id, id);
              changed = true;
            }
          }
          await c.execute('DELETE FROM nation_join_requests WHERE nation_id=?', [id]);
        }
        await c.execute(
          'UPDATE nations SET display_name=?,color=?,invite_only=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?',
          [display, color, invite, id],
        );
        if (changed) await both(c);
        return readNation(c, await nation(c, id), await targetStatus(c));
      },
    );
  }
  async join(raw: string | undefined, id: number) {
    return this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        unaffiliated(a);
        const n = await nation(c, id);
        if (n.invite_only !== 0) conflict();
        await assign(c, a.id, id);
        await both(c);
        return readNation(c, n, await targetStatus(c));
      },
    );
  }
  async leave(raw: string | undefined, id: number, uid: number) {
    await this.mutate(
      raw,
      async () => [uid],
      async (c, a) => {
        const n = await nation(c, id);
        if (a.id !== uid) leader(n, a);
        const u = (await user(c, uid)) ?? missing();
        if (u.nation_id !== id || uid === n.leader_id) conflict();
        await depart(c, uid);
        await both(c);
      },
    );
  }
  async transfer(raw: string | undefined, id: number, uid: number) {
    return this.mutate(
      raw,
      async () => [uid],
      async (c, a) => {
        const n = await nation(c, id);
        leader(n, a);
        const u = (await user(c, uid)) ?? missing();
        if (u.nation_id !== id) conflict();
        if (uid !== a.id) {
          await c.execute('UPDATE nations SET leader_id=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?', [
            uid,
            id,
          ]);
          await both(c);
        }
        return readNation(c, await nation(c, id), await targetStatus(c));
      },
    );
  }
  async apply(raw: string | undefined, id: number) {
    return this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        unaffiliated(a);
        if ((await nation(c, id)).invite_only !== 1) conflict();
        await c.execute(
          'INSERT INTO nation_join_requests(user_id,nation_id) VALUES (?,?) ON DUPLICATE KEY UPDATE nation_id=?,created_at=UTC_TIMESTAMP(6)',
          [a.id, id, id],
        );
        return { nationId: id, userId: a.id };
      },
    );
  }
  async reject(raw: string | undefined, id: number, uid: number) {
    await this.mutate(
      raw,
      async () => [uid],
      async (c, a) => {
        const n = await nation(c, id);
        if (a.id !== uid) leader(n, a);
        if ((await request(c, uid))?.nation_id !== id) missing();
        await clearRequest(c, uid);
      },
    );
  }
  async accept(raw: string | undefined, id: number, uid: number) {
    return this.mutate(
      raw,
      async () => [uid],
      async (c, a) => {
        const n = await nation(c, id);
        leader(n, a);
        const u = (await user(c, uid)) ?? missing();
        unaffiliated(u);
        if (n.invite_only !== 1 || (await request(c, uid))?.nation_id !== id) conflict();
        await assign(c, uid, id);
        await both(c);
        return readNation(c, n, await targetStatus(c));
      },
    );
  }
  async remove(raw: string | undefined, id: number) {
    await this.mutate(
      raw,
      async (c, a) => {
        leader(await nation(c, id), a);
        const [rows] = await c.execute<RowDataPacket[]>(
          'SELECT id FROM users WHERE nation_id=? UNION SELECT user_id AS id FROM nation_join_requests WHERE nation_id=?',
          [id, id],
        );
        return rows.map((r) => Number(r.id));
      },
      async (c, a) => {
        leader(await nation(c, id), a);
        await c.execute('UPDATE states SET leader_id=NULL WHERE nation_id=?', [id]);
        await c.execute(
          'UPDATE users SET state_id=NULL,nation_id=NULL,updated_at=UTC_TIMESTAMP(6) WHERE nation_id=?',
          [id],
        );
        await c.execute('DELETE FROM states WHERE nation_id=?', [id]);
        await c.execute('DELETE FROM nation_join_requests WHERE nation_id=?', [id]);
        const [r] = await c.execute<ResultSetHeader>(
          "UPDATE discord_nation_resources SET phase='retiring',updated_at=UTC_TIMESTAMP(6) WHERE nation_id=?",
          [id],
        );
        if (r.affectedRows !== 1) throw new Error('Missing nation resource ownership record');
        await c.execute('DELETE FROM nations WHERE id=?', [id]);
        await both(c);
      },
    );
  }
  async sync(raw: string | undefined) {
    const digest = tokenDigest(raw) ?? invalidSession();
    return consistentSnapshot(this.pool, async (c) => {
      const observed = (await session(c, digest)) ?? invalidSession();
      const a = (await user(c, observed.user_id)) ?? invalidSession();
      if (a.auth_version !== observed.auth_version) invalidSession();
      return targetStatus(c);
    });
  }
  async cancel(raw: string | undefined, kind: IdentityKind) {
    await this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        await c.execute(`DELETE FROM ${challengeTables[kind]} WHERE user_id=?`, [a.id]);
      },
    );
  }
  async unlink(raw: string | undefined, kind: IdentityKind) {
    await this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        const [r] = await c.execute<ResultSetHeader>(
          `DELETE FROM ${accountTables[kind]} WHERE user_id=?`,
          [a.id],
        );
        if (r.affectedRows > 0) await identityChanged(c, a.id, kind);
      },
    );
  }
  async discordChallenge(raw: string | undefined, username: string) {
    if (!discordUsernameSchema.safeParse(username).success)
      fail(422, 'USERNAME_INVALID', 'Invalid Discord username.');
    const token = newToken();
    return this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        await ensureUnlinked(c, a.id, 'discord');
        await c.execute('DELETE FROM discord_verification_tokens WHERE user_id=?', [a.id]);
        await c.execute(
          'INSERT INTO discord_verification_tokens(user_id,token_hash,expected_username,auth_version,identity_revision,expires_at) VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE))',
          [a.id, tokenDigest(token)!, username, a.auth_version, a.identity_revision],
        );
        const r = await one<RowDataPacket>(
          c,
          'SELECT expires_at FROM discord_verification_tokens WHERE user_id=?',
          [a.id],
        );
        if (!r) throw new Error('Missing challenge');
        return { token, expiresAt: sqlUtcToIso(r.expires_at) };
      },
    );
  }
  async minecraftChallenge(raw: string | undefined, username: string) {
    if (!minecraftUsernameSchema.safeParse(username).success)
      fail(422, 'USERNAME_INVALID', 'Invalid Minecraft username.');
    const observed = await this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        await ensureUnlinked(c, a.id, 'minecraft');
        return a;
      },
    );
    const online = await bounded((signal) => this.link.resolveOnline(username, signal)).catch(
      () => null,
    );
    if (
      !online ||
      !minecraftUsernameSchema.safeParse(online.username).success ||
      online.username.toLowerCase() !== username.toLowerCase()
    )
      return fail(503, 'MINECRAFT_UNAVAILABLE', 'Online identity unavailable.');
    const uuid = uuidToBinary(online.uuid);
    if (uuid.every((b) => b === 0)) throw new Error('Invalid external identity');
    const token = newToken();
    await this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        if (a.id !== observed.id || !validVersions(a, observed)) conflict();
        await ensureUnlinked(c, a.id, 'minecraft');
        if (await one(c, 'SELECT user_id FROM minecraft_accounts WHERE uuid=?', [uuid])) conflict();
        await c.execute('DELETE FROM minecraft_verification_tokens WHERE user_id=?', [a.id]);
        await c.execute(
          'INSERT INTO minecraft_verification_tokens(user_id,token_hash,expected_uuid,expected_username,auth_version,identity_revision,expires_at) VALUES (?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE))',
          [a.id, tokenDigest(token)!, uuid, online.username, a.auth_version, a.identity_revision],
        );
      },
    );
    const outcome = await bounded((signal) => this.link.deliver(online.uuid, token, signal)).catch(
      () => 'uncertain' as const,
    );
    if (outcome === 'unavailable')
      fail(503, 'MINECRAFT_UNAVAILABLE', 'Private delivery unavailable.');
    if (outcome !== 'accepted')
      fail(504, 'OUTCOME_UNKNOWN', 'Delivery uncertain. Inspect before reissuing.');
    return { accepted: true };
  }
  async confirmMinecraft(raw: string | undefined, token: string) {
    const digest = tokenDigest(token) ?? invalidToken();
    return this.mutate(
      raw,
      async () => [],
      async (c, a) => {
        const t = await one<Challenge>(
          c,
          'SELECT user_id,expected_uuid,expected_username,auth_version,identity_revision FROM minecraft_verification_tokens WHERE user_id=? AND token_hash=? AND expires_at>UTC_TIMESTAMP(6)',
          [a.id, digest],
        );
        if (!t || !t.expected_uuid || !validVersions(t, a)) return invalidToken();
        await ensureUnlinked(c, a.id, 'minecraft');
        await c.execute('INSERT INTO minecraft_accounts(user_id,uuid,username) VALUES (?,?,?)', [
          a.id,
          t.expected_uuid,
          t.expected_username,
        ]);
        await identityChanged(c, a.id, 'minecraft');
        return { username: t.expected_username };
      },
    );
  }
  /** Trusted internal bot assertion only. No HTTP route until bot credential/guild scope in Phase 7. */
  async confirmDiscord(
    websiteUsername: string,
    discordId: string,
    discordUsername: string,
    token: string,
  ) {
    if (
      !validUsername(websiteUsername) ||
      !discordIdSchema.safeParse(discordId).success ||
      !discordUsernameSchema.safeParse(discordUsername).success
    )
      invalidToken();
    const digest = tokenDigest(token) ?? invalidToken();
    try {
      return await transaction(this.pool, async (c) => {
        await lockMutex(c, 'membership');
        const initial =
          (await one<User>(c, 'SELECT id FROM users WHERE username=?', [websiteUsername])) ??
          invalidToken();
        await lockUsers(c, [initial.id]);
        const a = (await user(c, initial.id)) ?? invalidToken();
        const t = await one<Challenge>(
          c,
          'SELECT user_id,expected_username,auth_version,identity_revision FROM discord_verification_tokens WHERE user_id=? AND token_hash=? AND expires_at>UTC_TIMESTAMP(6)',
          [a.id, digest],
        );
        if (!t || t.expected_username !== discordUsername || !validVersions(t, a))
          return invalidToken();
        await ensureUnlinked(c, a.id, 'discord');
        await c.execute(
          'INSERT INTO discord_accounts(user_id,discord_id,username) VALUES (?,?,?)',
          [a.id, discordId, discordUsername],
        );
        await identityChanged(c, a.id, 'discord');
        return { username: discordUsername };
      });
    } catch (e) {
      if (databaseErrorCode(e) === 'ER_DUP_ENTRY') conflict();
      throw e;
    }
  }
}
