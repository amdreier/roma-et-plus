import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import {
  binaryToUuid,
  consistentSnapshot,
  databaseNow,
  enqueueReconciliation,
  transaction,
  uint64String,
} from '@rep/database';

// Firewall has additional instance/per-address evidence requirements; do not use
// this certification path for it. Phase 8 will implement its own finalizer.
export type Lane = 'minecraft' | 'discord';
export type Mode = 'observe' | 'managed';
export type Job = { id: string; revision: string; originTrace: string; attempts: number };
export type Claim = { service: Lane; id: string; jobs: readonly Job[] };
export type Snapshot<D> = {
  service: Lane;
  claimId: string;
  generation: string;
  revision: string;
  mode: Mode;
  now: string;
  data: D;
};
export type Finish =
  | { kind: 'verified' | 'observed' }
  | { kind: 'retry'; code: string; delaySeconds: number; laneBackoff: boolean };
export type Completion = 'done' | 'pending' | 'lost';
const LEASE_SECONDS = 120;
const MAX_BATCH = 32;

function lane(value: Lane): void {
  if (value !== 'minecraft' && value !== 'discord')
    throw new Error('Unsupported reconciliation lane');
}
function mode(value: unknown): value is Mode {
  return value === 'observe' || value === 'managed';
}
async function target(c: PoolConnection, service: Lane, lock: boolean): Promise<RowDataPacket> {
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT mode,desired_revision,next_attempt_at FROM integration_targets WHERE service=?${lock ? ' FOR UPDATE' : ''}`,
    [service],
  );
  if (rows.length !== 1 || !rows[0]) throw new Error('Missing integration target');
  return rows[0];
}
async function generation(c: PoolConnection): Promise<string> {
  const [rows] = await c.query<RowDataPacket[]>(
    'SELECT generation FROM deployment_state WHERE id=1',
  );
  if (rows.length !== 1 || !Buffer.isBuffer(rows[0]?.generation))
    throw new Error('Missing deployment generation');
  return binaryToUuid(rows[0].generation);
}
function job(row: RowDataPacket): Job {
  if (
    !Buffer.isBuffer(row.origin_trace_id) ||
    row.origin_trace_id.length !== 16 ||
    !Number.isSafeInteger(row.attempts)
  )
    throw new Error('Invalid claimed row');
  return {
    id: uint64String(row.id),
    revision: uint64String(row.revision),
    originTrace: row.origin_trace_id.toString('hex'),
    attempts: row.attempts,
  };
}
function placeholders(claim: Claim): string {
  lane(claim.service);
  if (
    claim.jobs.length < 1 ||
    claim.jobs.length > MAX_BATCH ||
    new Set(claim.jobs.map((j) => uint64String(j.id))).size !== claim.jobs.length
  )
    throw new Error('Invalid claim set');
  return claim.jobs.map(() => '?').join(',');
}
async function ownership(
  c: PoolConnection,
  claim: Claim,
  now: string,
  lock: boolean,
): Promise<boolean> {
  placeholders(claim);
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT id,claim_until FROM integration_outbox WHERE service=? AND kind='reconcile' AND state='running' AND claim_id=?${lock ? ' FOR UPDATE' : ''}`,
    [claim.service, claim.id],
  );
  const ids = new Set(claim.jobs.map((j) => j.id));
  return (
    rows.length === ids.size &&
    rows.every(
      (r) =>
        ids.has(uint64String(r.id)) && typeof r.claim_until === 'string' && r.claim_until > now,
    )
  );
}
async function updateClaim(
  c: PoolConnection,
  claim: Claim,
  set: string,
  args: (string | number | null)[],
): Promise<void> {
  const [result] = await c.execute<ResultSetHeader>(
    `UPDATE integration_outbox SET ${set} WHERE service=? AND kind='reconcile' AND state='running' AND claim_id=? AND id IN (${placeholders(claim)})`,
    [...args, claim.service, claim.id, ...claim.jobs.map((j) => j.id)],
  );
  if (result.affectedRows !== claim.jobs.length) throw new Error('Claim ownership changed');
}

/** One executor per lane. Expired claims are NOT automatically reclaimed. */
export async function claimReconciliation(
  pool: Pool,
  service: Lane,
  limit = MAX_BATCH,
): Promise<Claim | null> {
  lane(service);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH)
    throw new Error('Invalid batch limit');
  const id = randomUUID();
  return transaction(pool, async (c) => {
    const t = await target(c, service, true);
    const now = await databaseNow(c);
    if (!mode(t.mode) || (t.next_attempt_at !== null && t.next_attempt_at > now)) return null;
    // A running row, expired or not, indicates the preceding executor must be
    // resolved. Target-row serialization makes concurrent claims cooperate.
    const [running] = await c.execute<RowDataPacket[]>(
      "SELECT id FROM integration_outbox WHERE service=? AND kind='reconcile' AND state='running' LIMIT 1",
      [service],
    );
    if (running.length) return null;
    const [rows] = await c.execute<RowDataPacket[]>(
      `SELECT id,revision,origin_trace_id,attempts FROM integration_outbox WHERE service=? AND kind='reconcile' AND state='pending' AND next_attempt_at<=? ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`,
      [service, now],
    );
    if (!rows.length) return null;
    const jobs = rows.map((r) => {
      const j = job(r);
      return { ...j, attempts: j.attempts + 1 };
    });
    const claim = { service, id, jobs };
    const [result] = await c.execute<ResultSetHeader>(
      `UPDATE integration_outbox SET state='running',attempts=attempts+1,claim_id=?,claim_until=DATE_ADD(CAST(? AS DATETIME(6)),INTERVAL ${LEASE_SECONDS} SECOND),error_code=NULL WHERE service=? AND kind='reconcile' AND state='pending' AND id IN (${placeholders(claim)})`,
      [id, now, service, ...jobs.map((j) => j.id)],
    );
    if (result.affectedRows !== jobs.length) throw new Error('Claim set changed');
    return claim;
  });
}

/** Call every 30s in the future live executor; failure stops new remote operations. */
export async function renewClaim(pool: Pool, claim: Claim): Promise<boolean> {
  return transaction(pool, async (c) => {
    const t = await target(c, claim.service, true);
    const now = await databaseNow(c);
    if (!mode(t.mode) || !(await ownership(c, claim, now, true))) return false;
    await updateClaim(
      c,
      claim,
      `claim_until=DATE_ADD(CAST(? AS DATETIME(6)),INTERVAL ${LEASE_SECONDS} SECOND)`,
      [now],
    );
    return true;
  });
}

/** Reader must perform only SQL. One snapshot; no network calls inside it. */
export async function loadPassSnapshot<D>(
  pool: Pool,
  claim: Claim,
  reader: (c: PoolConnection, now: string) => Promise<D>,
): Promise<Snapshot<D> | null> {
  return consistentSnapshot(pool, async (c, now) => {
    const t = await target(c, claim.service, false);
    if (!mode(t.mode) || !(await ownership(c, claim, now, false))) return null;
    const revision = uint64String(t.desired_revision);
    if (claim.jobs.some((j) => BigInt(j.revision) > BigInt(revision)))
      throw new Error('Claim revision exceeds desired state');
    return {
      service: claim.service,
      claimId: claim.id,
      mode: t.mode,
      generation: await generation(c),
      revision,
      now,
      data: await reader(c, now),
    };
  });
}

/** Conservative whole-snapshot check. Adapters may later implement narrower
 * revalidation for independently safe work. This is not remote fencing. */
export async function snapshotStillCurrent<D>(
  pool: Pool,
  claim: Claim,
  snapshot: Snapshot<D>,
): Promise<boolean> {
  if (snapshot.service !== claim.service || snapshot.claimId !== claim.id) return false;
  return consistentSnapshot(pool, async (c, now) => {
    const t = await target(c, claim.service, false);
    return (
      t.mode === snapshot.mode &&
      uint64String(t.desired_revision) === snapshot.revision &&
      (await generation(c)) === snapshot.generation &&
      (await ownership(c, claim, now, false))
    );
  });
}

/** Bounded jitter for local retries; an explicit external minimum is never capped. */
export function retryDelay(attempt: number, minimum = 0, random = Math.random): number {
  if (!Number.isInteger(attempt) || attempt < 1 || !Number.isSafeInteger(minimum) || minimum < 0)
    throw new Error('Invalid retry input');
  const unit = random();
  if (!Number.isFinite(unit) || unit < 0 || unit >= 1) throw new Error('Invalid retry jitter');
  const base = Math.min(300, 2 ** Math.min(attempt, 9));
  return Math.max(minimum, Math.min(300, Math.ceil(base * (1 + unit / 2))));
}

/** Only an adapter that completely verified the fixed snapshot may report
 * verified. Observations in observe mode complete requests, not applied state. */
export async function finishPass<D>(
  pool: Pool,
  claim: Claim,
  snapshot: Snapshot<D>,
  result: Finish,
): Promise<Completion> {
  if (snapshot.service !== claim.service || snapshot.claimId !== claim.id)
    throw new Error('Snapshot claim mismatch');
  if (
    result.kind === 'retry' &&
    (!/^[A-Z][A-Z0-9_]{0,63}$/.test(result.code) ||
      !Number.isSafeInteger(result.delaySeconds) ||
      result.delaySeconds < 1)
  )
    throw new Error('Invalid retry result');
  return transaction(pool, async (c) => {
    const t = await target(c, claim.service, true);
    const now = await databaseNow(c);
    if (!(await ownership(c, claim, now, true))) return 'lost';
    const sameGeneration = (await generation(c)) === snapshot.generation;
    const current =
      sameGeneration &&
      t.mode === snapshot.mode &&
      uint64String(t.desired_revision) === snapshot.revision;
    const verified = current && snapshot.mode === 'managed' && result.kind === 'verified';
    const observed = current && snapshot.mode === 'observe' && result.kind === 'observed';
    if (verified || observed) {
      if (verified)
        await c.execute(
          "UPDATE integration_targets SET applied_revision=?,applied_generation=UNHEX(REPLACE(?,'-','')),observed_at=?,last_success_at=?,last_error_code=NULL,next_attempt_at=NULL WHERE service=?",
          [snapshot.revision, snapshot.generation, snapshot.now, now, claim.service],
        );
      else
        await c.execute(
          'UPDATE integration_targets SET last_success_at=?,last_error_code=NULL,next_attempt_at=NULL WHERE service=?',
          [now, claim.service],
        );
      await updateClaim(
        c,
        claim,
        "state='done',claim_id=NULL,claim_until=NULL,finished_at=?,error_code=NULL",
        [now],
      );
      return 'done';
    }
    // Preserve a dependency-wide backoff even if desired revision changed while
    // the call was in flight. New jobs must not bypass an external Retry-After.
    const code = result.kind === 'retry' ? result.code : 'SNAPSHOT_OBSOLETE';
    const delay = result.kind === 'retry' ? result.delaySeconds : 1;
    await updateClaim(
      c,
      claim,
      "state='pending',claim_id=NULL,claim_until=NULL,finished_at=NULL,next_attempt_at=DATE_ADD(CAST(? AS DATETIME(6)),INTERVAL ? SECOND),error_code=?",
      [now, delay, code],
    );
    if (sameGeneration && result.kind === 'retry' && result.laneBackoff) {
      await c.execute(
        'UPDATE integration_targets SET last_error_code=?,next_attempt_at=GREATEST(COALESCE(next_attempt_at,CAST(? AS DATETIME(6))),DATE_ADD(CAST(? AS DATETIME(6)),INTERVAL ? SECOND)) WHERE service=?',
        [code, now, now, delay, claim.service],
      );
    } else if (sameGeneration)
      await c.execute('UPDATE integration_targets SET last_error_code=? WHERE service=?', [
        code,
        claim.service,
      ]);
    return 'pending';
  });
}

/** Release a claim when no external call has begun, including disabled mode
 * or snapshot-read failure. The caller must not use this for an in-flight RPC. */
export async function releaseUnstartedClaim(pool: Pool, claim: Claim): Promise<Completion> {
  return transaction(pool, async (c) => {
    await target(c, claim.service, true);
    const now = await databaseNow(c);
    if (!(await ownership(c, claim, now, true))) return 'lost';
    await updateClaim(
      c,
      claim,
      "state='pending',claim_id=NULL,claim_until=NULL,finished_at=NULL,next_attempt_at=DATE_ADD(CAST(? AS DATETIME(6)),INTERVAL 2 SECOND),error_code='SNAPSHOT_UNAVAILABLE'",
      [now],
    );
    return 'pending';
  });
}

/** Explicit offline recovery only; caller must have independently verified the
 * old executor stopped. No automatic lease-based fencing or reclaims. */
export async function recoverExpiredClaims(
  pool: Pool,
  service: Lane,
  confirmedStopped: true,
): Promise<number> {
  lane(service);
  if (confirmedStopped !== true) throw new Error('Executor termination not confirmed');
  return transaction(pool, async (c) => {
    const t = await target(c, service, true);
    if (t.mode !== 'disabled') throw new Error('Disable lane before claim recovery');
    const now = await databaseNow(c);
    const [result] = await c.execute<ResultSetHeader>(
      "UPDATE integration_outbox SET state='pending',claim_id=NULL,claim_until=NULL,finished_at=NULL,next_attempt_at=?,error_code='EXECUTOR_STOPPED' WHERE service=? AND kind='reconcile' AND state='running' AND claim_until<=?",
      [now, service, now],
    );
    return result.affectedRows;
  });
}

/** Producer uses the existing backend grant, not worker grant escalation.
 * Periodic coalescing considers only unclaimed due work. Manual/startup hints
 * can always request distinct observation work (without advancing revision). */
export async function requestObservation(
  pool: Pool,
  service: Lane,
  trace: Buffer,
  periodic = false,
): Promise<boolean> {
  lane(service);
  return transaction(pool, async (c) => {
    const t = await target(c, service, true);
    if (!mode(t.mode)) return false;
    if (periodic) {
      const now = await databaseNow(c);
      const [rows] = await c.execute<RowDataPacket[]>(
        "SELECT id FROM integration_outbox WHERE service=? AND kind='reconcile' AND state='pending' AND next_attempt_at<=? LIMIT 1",
        [service, now],
      );
      if (rows.length) return false;
    }
    await enqueueReconciliation(c, service, false, trace);
    return true;
  });
}
