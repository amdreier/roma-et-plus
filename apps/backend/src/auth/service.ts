import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { ApiError, newTrace, traceStorage } from '@rep/common';
import {
  consistentSnapshot,
  transaction,
  databaseErrorCode,
  ipv4ToBinary,
  renewLease,
  sqlUtcToIso,
  binaryToUuid,
} from '@rep/database';
import { Passwords, requirePassword } from './password.js';
import { publicIpv4 } from './limits.js';

const invalidLogin = () => new ApiError(401, 'INVALID_LOGIN', 'Invalid username or password.');
const invalidSession = () => new ApiError(401, 'SESSION_INVALID', 'Sign in required.');
const invalidToken = () => new ApiError(422, 'TOKEN_INVALID', 'Invalid or expired token.');
export const validUsername = (s: string) =>
  s.length >= 3 && s.length <= 32 && !/[^A-Za-z0-9_.-]/.test(s);
export const newToken = () => randomBytes(32).toString('base64url');
export function tokenDigest(token: string | undefined): Buffer | undefined {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  const b = Buffer.from(token, 'base64url');
  if (b.length !== 32 || b.toString('base64url') !== token) return undefined;
  return createHash('sha256').update(token, 'ascii').digest();
}
interface User extends RowDataPacket {
  id: number;
  username: string;
  password_hash: string | null;
  auth_version: number;
  identity_revision: string;
  nation_id: number | null;
  state_id: number | null;
}
interface Session extends RowDataPacket {
  user_id: number;
  expires_at: string;
  auth_version: number;
}
interface Reset extends RowDataPacket {
  user_id: number;
  auth_version: number;
  identity_revision: string;
  expires_at: string;
}
interface MinecraftLink extends RowDataPacket {
  uuid: Buffer;
  username: string;
}
export interface RecoveryPort {
  // Must resolve authenticated exact UUID; no username fallback. The lab default is disabled.
  online(uuid: string, signal: AbortSignal): Promise<boolean>;
  deliver(uuid: string, token: string, signal: AbortSignal): Promise<void>;
}
async function bounded<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Recovery deadline'));
        }, 5000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
export const disabledRecovery: RecoveryPort = {
  async online() {
    return false;
  },
  async deliver() {
    throw new Error('Recovery delivery disabled');
  },
};
async function userById(c: PoolConnection, id: number, lock = false): Promise<User | undefined> {
  const [rows] = await c.execute<User[]>(
    `SELECT id,username,password_hash,auth_version,identity_revision,nation_id,state_id FROM users WHERE id=?${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0];
}
async function userByName(c: PoolConnection, username: string): Promise<User | undefined> {
  const [rows] = await c.execute<User[]>(
    'SELECT id,username,password_hash,auth_version,identity_revision,nation_id,state_id FROM users WHERE username=?',
    [username],
  );
  return rows[0];
}
async function sessionByDigest(c: PoolConnection, digest: Buffer): Promise<Session | undefined> {
  const [rows] = await c.execute<Session[]>(
    'SELECT user_id,expires_at,auth_version FROM sessions WHERE token_hash=? AND expires_at>UTC_TIMESTAMP(6)',
    [digest],
  );
  return rows[0];
}
async function resetByDigest(c: PoolConnection, digest: Buffer): Promise<Reset | undefined> {
  const [rows] = await c.execute<Reset[]>(
    'SELECT user_id,auth_version,identity_revision,expires_at FROM password_reset_tokens WHERE token_hash=? AND expires_at>UTC_TIMESTAMP(6)',
    [digest],
  );
  return rows[0];
}
async function mcLink(c: PoolConnection, id: number): Promise<MinecraftLink | undefined> {
  const [rows] = await c.execute<MinecraftLink[]>(
    'SELECT uuid,username FROM minecraft_accounts WHERE user_id=?',
    [id],
  );
  return rows[0];
}
function versionsMatch(
  a: { auth_version: number; identity_revision: string },
  b: { auth_version: number; identity_revision: string },
): boolean {
  return a.auth_version === b.auth_version && a.identity_revision === b.identity_revision;
}
async function issueReset(
  c: PoolConnection,
  user: User,
  source: 'minecraft' | 'operator',
  digest: Buffer,
): Promise<void> {
  await c.execute('DELETE FROM password_reset_tokens WHERE user_id=?', [user.id]);
  await c.execute(
    `INSERT INTO password_reset_tokens(user_id,token_hash,source,auth_version,identity_revision,expires_at)
    VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 15 MINUTE))`,
    [user.id, digest, source, user.auth_version, user.identity_revision],
  );
}
export class AuthService {
  private constructor(
    private readonly pool: Pool,
    private readonly passwords: Passwords,
    private readonly dummy: string,
    private readonly recovery: RecoveryPort,
    private readonly capacity: number,
  ) {}
  static async create(
    pool: Pool,
    pepper: Buffer,
    recovery: RecoveryPort = disabledRecovery,
    capacity = 4096,
  ): Promise<AuthService> {
    const passwords = new Passwords(pepper);
    return new AuthService(pool, passwords, await passwords.hash(newToken()), recovery, capacity);
  }
  async signup(username: string, password: string) {
    if (!validUsername(username)) throw new ApiError(422, 'USERNAME_INVALID', 'Invalid username.');
    const hash = await this.passwords.hash(password);
    try {
      return await transaction(this.pool, async (c) => {
        const [result] = await c.execute<ResultSetHeader>(
          'INSERT INTO users(username,password_hash) VALUES (?,?)',
          [username, hash],
        );
        return { id: result.insertId, username };
      });
    } catch (error) {
      if (databaseErrorCode(error) === 'ER_DUP_ENTRY')
        throw new ApiError(409, 'USERNAME_EXISTS', 'Username already exists.');
      throw error;
    }
  }
  async login(username: string, password: string, ip: string | undefined) {
    const observed = validUsername(username)
      ? await consistentSnapshot(this.pool, (c) => userByName(c, username))
      : undefined;
    const verified = await this.passwords.verify(password, observed?.password_hash ?? this.dummy);
    if (!observed?.password_hash || !verified) throw invalidLogin();
    const raw = newToken();
    const digest = tokenDigest(raw)!;
    const trace = Buffer.from((traceStorage.getStore() ?? newTrace()).traceId, 'hex');
    return transaction(this.pool, async (c) => {
      const user = await userById(c, observed.id, true);
      if (
        !user ||
        user.password_hash !== observed.password_hash ||
        user.auth_version !== observed.auth_version
      )
        throw invalidLogin();
      await c.execute(
        `INSERT INTO sessions(token_hash,user_id,expires_at,auth_version)
        VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 24 HOUR),?)`,
        [digest, user.id, user.auth_version],
      );
      await c.execute(
        'UPDATE users SET last_login_at=UTC_TIMESTAMP(6),login_count=login_count+1,updated_at=UTC_TIMESTAMP(6) WHERE id=?',
        [user.id],
      );
      const session = await sessionByDigest(c, digest);
      if (!session) throw new Error('New session missing');
      const verifiedIp = publicIpv4(ip);
      const lease = verifiedIp
        ? await renewLease(c, user.id, ipv4ToBinary(verifiedIp), trace, this.capacity)
        : undefined;
      const network =
        lease?.status === 'pending'
          ? { status: 'pending', expiresAt: sqlUtcToIso(lease.expiresAt), revision: lease.revision }
          : { status: lease?.status === 'capacity' ? 'capacity-exhausted' : 'unknown' };
      return {
        sessionToken: raw,
        expiresAt: sqlUtcToIso(session.expires_at),
        user: { id: user.id, username: user.username },
        network,
      };
    });
  }
  /** All authenticated mutations use this user lock then reread the session. No network I/O in callback. */
  async withSession<T>(
    raw: string | undefined,
    work: (c: PoolConnection, user: User, session: Session) => Promise<T>,
  ): Promise<T> {
    const digest = tokenDigest(raw);
    if (!digest) throw invalidSession();
    return transaction(this.pool, async (c) => {
      const observed = await sessionByDigest(c, digest);
      if (!observed) throw invalidSession();
      const user = await userById(c, observed.user_id, true);
      const session = await sessionByDigest(c, digest);
      if (
        !user ||
        !session ||
        session.user_id !== user.id ||
        session.auth_version !== user.auth_version
      )
        throw invalidSession();
      return work(c, user, session);
    });
  }
  async me(raw: string | undefined) {
    return this.withSession(raw, async (c, user, session) => {
      const mc = await mcLink(c, user.id);
      const [discord] = await c.execute<RowDataPacket[]>(
        'SELECT username FROM discord_accounts WHERE user_id=?',
        [user.id],
      );
      const [nation] = await c.execute<RowDataPacket[]>(
        'SELECT leader_id FROM nations WHERE id=?',
        [user.nation_id],
      );
      return {
        id: user.id,
        username: user.username,
        minecraftUsername: mc?.username ?? null,
        discordUsername: discord[0]?.username ?? null,
        nationId: user.nation_id,
        stateId: user.state_id,
        isLeader: nation[0]?.leader_id === user.id,
        sessionExpiresAt: sqlUtcToIso(session.expires_at),
      };
    });
  }
  async network(raw: string | undefined, ip: string | undefined) {
    return this.withSession(raw, async (c, user) => {
      const verifiedIp = publicIpv4(ip);
      if (!verifiedIp) return { status: 'unknown' };
      const [rows] = await c.execute<RowDataPacket[]>(
        'SELECT expires_at FROM ip_access_leases WHERE user_id=? AND ip=? AND expires_at>UTC_TIMESTAMP(6)',
        [user.id, ipv4ToBinary(verifiedIp)],
      );
      // No worker/agent confirmation exists in Phase 3; never claim applied. Later phases implement evidence and bounded wait.
      return rows[0]
        ? { status: 'pending', expiresAt: sqlUtcToIso(rows[0].expires_at) }
        : { status: 'not-authorized' };
    });
  }
  async logout(raw: string | undefined): Promise<void> {
    try {
      await this.withSession(raw, async (c) => {
        await c.execute('DELETE FROM sessions WHERE token_hash=?', [tokenDigest(raw)!]);
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'SESSION_INVALID')) throw error;
    }
  }
  async checkReset(raw: string): Promise<boolean> {
    const digest = tokenDigest(raw);
    if (!digest) return false;
    return consistentSnapshot(this.pool, async (c) => {
      const reset = await resetByDigest(c, digest);
      if (!reset) return false;
      const user = await userById(c, reset.user_id);
      return !!user && versionsMatch(reset, user);
    });
  }
  async resetPassword(raw: string, password: string): Promise<void> {
    requirePassword(password);
    const digest = tokenDigest(raw);
    if (!digest || !(await this.checkReset(raw))) throw invalidToken();
    const hash = await this.passwords.hash(password);
    await transaction(this.pool, async (c) => {
      const observed = await resetByDigest(c, digest);
      if (!observed) throw invalidToken();
      const user = await userById(c, observed.user_id, true);
      const reset = await resetByDigest(c, digest);
      if (!user || !reset || reset.user_id !== user.id || !versionsMatch(reset, user))
        throw invalidToken();
      await c.execute(
        'UPDATE users SET password_hash=?,auth_version=auth_version+1,updated_at=UTC_TIMESTAMP(6) WHERE id=?',
        [hash, user.id],
      );
      for (const table of [
        'sessions',
        'password_reset_tokens',
        'discord_verification_tokens',
        'minecraft_verification_tokens',
      ])
        await c.execute(`DELETE FROM ${table} WHERE user_id=?`, [user.id]);
    });
  }
  async recoverMinecraft(username: string): Promise<void> {
    if (!validUsername(username)) return;
    const observed = await consistentSnapshot(this.pool, async (c) => {
      const user = await userByName(c, username);
      const link = user ? await mcLink(c, user.id) : undefined;
      return user && link ? { user, uuid: binaryToUuid(link.uuid) } : undefined;
    });
    if (!observed) return;
    try {
      if (!(await bounded((signal) => this.recovery.online(observed.uuid, signal)))) return;
    } catch {
      return;
    }
    const raw = newToken();
    const issued = await transaction(this.pool, async (c) => {
      const user = await userById(c, observed.user.id, true);
      const link = user ? await mcLink(c, user.id) : undefined;
      if (
        !user ||
        !link ||
        !versionsMatch(user, observed.user) ||
        binaryToUuid(link.uuid) !== observed.uuid
      )
        return false;
      await issueReset(c, user, 'minecraft', tokenDigest(raw)!);
      return true;
    });
    if (issued) {
      try {
        await bounded((signal) => this.recovery.deliver(observed.uuid, raw, signal));
      } catch {
        /* Deliberate reissue only; never retry or log the credential. */
      }
    }
  }
  /** Owner-only invocation, never mounted as an HTTP route. Creates pending account if absent. */
  async operatorSetup(username: string): Promise<string> {
    if (!validUsername(username)) throw new ApiError(422, 'USERNAME_INVALID', 'Invalid username.');
    const raw = newToken();
    await transaction(this.pool, async (c) => {
      let observed = await userByName(c, username);
      if (!observed) {
        const [result] = await c.execute<ResultSetHeader>(
          'INSERT INTO users(username) VALUES (?)',
          [username],
        );
        observed = await userById(c, result.insertId);
      }
      const user = observed ? await userById(c, observed.id, true) : undefined;
      if (!user) throw new Error('Setup account missing');
      await issueReset(c, user, 'operator', tokenDigest(raw)!);
    });
    return raw;
  }
}
