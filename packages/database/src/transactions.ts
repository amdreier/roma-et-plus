import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { checkout } from './connection.js';
import { setTimeout as sleep } from 'node:timers/promises';

export class CommitOutcomeUnknown extends Error {
  constructor() {
    super('Database commit outcome is unknown; inspect authoritative state before retrying');
  }
}

export function databaseErrorCode(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[A-Z0-9_]{1,64}$/.test(error.code)
  )
    return error.code;
  return 'DATABASE_ERROR';
}

const retryable = (error: unknown) =>
  ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(databaseErrorCode(error));

/** Callback may perform SQL only. Never make external calls or commit/rollback inside it. */
export async function transaction<T>(
  pool: Pool,
  work: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const connection = await checkout(pool);
    let committed = false;
    let destroy = false;
    let retry = false;
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();
      const result = await work(connection);
      try {
        await connection.commit();
        committed = true;
      } catch {
        destroy = true;
        // Even a lost response may represent a committed transaction. Never replay it.
        throw new CommitOutcomeUnknown();
      }
      return result;
    } catch (error) {
      if (!committed && !destroy) {
        try {
          await connection.rollback();
        } catch {
          destroy = true;
        }
      }
      retry = !destroy && retryable(error) && attempt < 3;
      if (!retry) throw error;
    } finally {
      if (destroy) connection.destroy();
      else connection.release();
    }
    await sleep(10 * attempt + Math.floor(Math.random() * 25));
  }
}

/** A read-only consistent snapshot and one database UTC timestamp, lossless to microseconds. */
export async function consistentSnapshot<T>(
  pool: Pool,
  work: (connection: PoolConnection, now: string) => Promise<T>,
): Promise<T> {
  const connection = await checkout(pool);
  let destroy = false;
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const now = await databaseNow(connection);
    const result = await work(connection, now);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      destroy = true;
    }
    throw error;
  } finally {
    if (destroy) connection.destroy();
    else connection.release();
  }
}

export async function databaseNow(connection: PoolConnection): Promise<string> {
  const [rows] = await connection.query<RowDataPacket[]>('SELECT UTC_TIMESTAMP(6) AS now_utc');
  const now: unknown = rows[0]?.now_utc;
  if (typeof now !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test(now)) {
    throw new Error('Unexpected database timestamp');
  }
  return now;
}

/** Acquire membership before users; lease_admission after users. Lock integration targets last. */
export async function lockMutex(
  connection: PoolConnection,
  name: 'membership' | 'lease_admission',
): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT name FROM domain_mutex WHERE name = ? FOR UPDATE',
    [name],
  );
  if (rows.length !== 1 || rows[0]?.name !== name)
    throw new Error('Required database mutex missing');
}

export async function lockUsers(connection: PoolConnection, ids: readonly number[]): Promise<void> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  for (const id of sorted) {
    if (!Number.isInteger(id) || id < 1 || id > 4294967295) throw new Error('Invalid user ID');
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT id FROM users WHERE id = ? FOR UPDATE',
      [id],
    );
    if (rows.length !== 1) throw new Error('User not found');
  }
}
