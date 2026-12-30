import { randomBytes } from 'node:crypto';
import type { Pool, PoolConnection } from 'mysql2/promise';
import {
  claimReconciliation,
  finishPass,
  loadPassSnapshot,
  releaseUnstartedClaim,
  renewClaim,
  retryDelay,
  snapshotStillCurrent,
} from './store.js';
import type { Claim, Completion, Finish, Lane, Snapshot } from './store.js';

export type PassContext<D> = {
  claim: Claim;
  snapshot: Snapshot<D>;
  traceId: string;
  signal: AbortSignal;
  /** Call immediately before each bounded remote read. */
  beforeRead: () => Promise<void>;
  /** Call immediately before each bounded remote mutation. */
  beforeMutation: () => Promise<void>;
};
export type ReconciliationAdapter<D> = {
  // SQL only. The store provides a coherent snapshot and releases the connection.
  readDesired: (c: PoolConnection, now: string) => Promise<D>;
  // Must honor cancellation, await all started I/O, and never launch background
  // work. Verified means complete readback, not merely successful commands.
  execute: (context: PassContext<D>) => Promise<Finish>;
};

/** One pass, no active runtime scheduler until real adapters exist. A caller
 * must await settlement before another pass; the deadline is cooperative, not
 * permission to leave an in-flight remote request behind or reclaim a claim. */
export async function runLaneOnce<D>(
  pool: Pool,
  service: Lane,
  adapter: ReconciliationAdapter<D>,
): Promise<Completion | 'idle'> {
  const claim = await claimReconciliation(pool, service);
  if (!claim) return 'idle';
  let snapshot: Snapshot<D> | null;
  try {
    snapshot = await loadPassSnapshot(pool, claim, adapter.readDesired);
  } catch {
    return releaseUnstartedClaim(pool, claim);
  }
  if (!snapshot) return releaseUnstartedClaim(pool, claim);
  const fixed = snapshot;
  const controller = new AbortController();
  const traceId = randomBytes(16).toString('hex');
  const deadline = setTimeout(() => controller.abort(), 90000);
  let renewal: Promise<void> | undefined;
  const heartbeat = setInterval(() => {
    if (controller.signal.aborted || renewal) return;
    renewal = (async () => {
      try {
        if (!(await renewClaim(pool, claim))) controller.abort();
      } catch {
        controller.abort();
      }
    })().finally(() => {
      renewal = undefined;
    });
  }, 30000);
  const beforeRead = async () => {
    controller.signal.throwIfAborted();
    if (!(await snapshotStillCurrent(pool, claim, fixed))) {
      controller.abort();
      throw new Error('Snapshot no longer current');
    }
    controller.signal.throwIfAborted();
  };
  const beforeMutation = async () => {
    if (fixed.mode !== 'managed') throw new Error('Remote mutation requires managed mode');
    await beforeRead();
  };
  const failure = (code: string): Finish => ({
    kind: 'retry',
    code,
    delaySeconds: retryDelay(Math.max(...claim.jobs.map((j) => j.attempts))),
    laneBackoff: true,
  });
  let result: Finish;
  try {
    await beforeRead();
    result = await adapter.execute({
      claim,
      snapshot: fixed,
      traceId,
      signal: controller.signal,
      beforeRead,
      beforeMutation,
    });
  } catch {
    result = failure(controller.signal.aborted ? 'PASS_INTERRUPTED' : 'ADAPTER_FAILURE');
  } finally {
    clearTimeout(deadline);
    clearInterval(heartbeat);
    // Ensure renewal cannot race finalization. A timeout does not detach RPCs.
    await renewal;
  }
  if (controller.signal.aborted && result.kind !== 'retry') result = failure('PASS_INTERRUPTED');
  return finishPass(pool, claim, fixed, result);
}
