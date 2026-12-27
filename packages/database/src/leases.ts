import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { databaseNow, lockMutex } from './transactions.js';
import { uint64String } from './values.js';

export const DEFAULT_LEASE_CAPACITY = 4096;
export type IntegrationService = 'discord' | 'firewall' | 'minecraft';

/** Called inside a backend transaction. Acquire target locks last, in service order. */
export async function enqueueReconciliation(
  connection: PoolConnection,
  service: IntegrationService,
  changed: boolean,
  traceId: Buffer,
): Promise<string> {
  if (traceId.length !== 16 || traceId.every((b) => b === 0))
    throw new Error('Invalid origin trace ID');
  const [targets] = await connection.execute<RowDataPacket[]>(
    'SELECT desired_revision FROM integration_targets WHERE service=? FOR UPDATE',
    [service],
  );
  if (targets.length !== 1) throw new Error('Missing integration target');
  const old = uint64String(targets[0]?.desired_revision);
  const revision = changed ? uint64String((BigInt(old) + 1n).toString()) : old;
  if (changed)
    await connection.execute('UPDATE integration_targets SET desired_revision=? WHERE service=?', [
      revision,
      service,
    ]);
  await connection.execute(
    "INSERT INTO integration_outbox (service,kind,revision,payload,origin_trace_id) VALUES (?,'reconcile',?,JSON_OBJECT(),?)",
    [service, revision, traceId],
  );
  return revision;
}

export type LeaseResult =
  { status: 'capacity' } | { status: 'pending'; expiresAt: string; revision: string };

/** Caller holds user's row lock, has validated the trusted public IPv4 and is in a READ COMMITTED transaction.
 * No IP history or client-supplied assertion may reach this helper. All lease writers must use the same mutex.
 * This helper acquires the firewall target last; don't acquire other integration locks after it. */
export async function renewLease(
  connection: PoolConnection,
  userId: number,
  ip: Buffer,
  traceId: Buffer,
  capacity = DEFAULT_LEASE_CAPACITY,
): Promise<LeaseResult> {
  if (
    !Number.isInteger(userId) ||
    userId < 1 ||
    userId > 4294967295 ||
    ip.length !== 4 ||
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > DEFAULT_LEASE_CAPACITY
  )
    throw new Error('Invalid lease input');
  await lockMutex(connection, 'lease_admission');
  const now = await databaseNow(connection);
  const [active] = await connection.execute<RowDataPacket[]>(
    'SELECT 1 AS present FROM ip_access_leases WHERE ip=? AND expires_at>? LIMIT 1',
    [ip, now],
  );
  if (active.length === 0) {
    const [counts] = await connection.execute<RowDataPacket[]>(
      'SELECT COUNT(DISTINCT ip) AS count FROM ip_access_leases WHERE expires_at>?',
      [now],
    );
    if (BigInt(uint64String(counts[0]?.count)) >= BigInt(capacity)) return { status: 'capacity' };
  }
  const [times] = await connection.execute<RowDataPacket[]>(
    'SELECT DATE_ADD(CAST(? AS DATETIME(6)), INTERVAL 30 DAY) AS expires_at',
    [now],
  );
  const expiresAt: unknown = times[0]?.expires_at;
  if (typeof expiresAt !== 'string') throw new Error('Unexpected lease expiry');
  // Authoritative expiry is exactly database now + 30 days. An unreliable host clock
  // must be handled by the later production clock gates.
  await connection.execute(
    `INSERT INTO ip_access_leases (user_id,ip,created_at,renewed_at,expires_at) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE renewed_at=?,expires_at=?`,
    [userId, ip, now, now, expiresAt, now, expiresAt],
  );
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT expires_at FROM ip_access_leases WHERE user_id=? AND ip=?',
    [userId, ip],
  );
  const actual: unknown = rows[0]?.expires_at;
  if (typeof actual !== 'string') throw new Error('Missing renewed lease');
  const revision = await enqueueReconciliation(connection, 'firewall', true, traceId);
  return { status: 'pending', expiresAt: actual, revision };
}
