import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import {
  loadDatabaseConfig,
  createDatabasePool,
  openDatabaseConnection,
  transaction,
  enqueueReconciliation,
} from '@rep/database';
import {
  claimReconciliation,
  loadPassSnapshot,
  snapshotStillCurrent,
  renewClaim,
  finishPass,
  recoverExpiredClaims,
  requestObservation,
  retryDelay,
} from '../../apps/worker/dist/reconcile/store.js';

import { runLaneOnce } from '../../apps/worker/dist/reconcile/pass.js';

const cfg = loadDatabaseConfig();
if (
  process.env.REP_PHASE6A_LAB !== '1' ||
  process.env.REP_MODE !== 'test' ||
  cfg.host !== 'mysql' ||
  cfg.port !== 3306 ||
  cfg.database !== 'repphase2test' ||
  cfg.user !== 'rep_owner'
)
  throw new Error('Refusing non-6A lab');
const backendCfg = loadDatabaseConfig({
  ...process.env,
  REP_DB_USER: 'rep_backend',
  REP_DB_PASSWORD: process.env.PHASE2_BACKEND_PASSWORD,
});
const workerCfg = loadDatabaseConfig({
  ...process.env,
  REP_DB_USER: 'rep_worker',
  REP_DB_PASSWORD: process.env.PHASE2_WORKER_PASSWORD,
});
const trace = () => randomBytes(16);
const readData = async (c) => {
  const [nations] = await c.query('SELECT id,identifier FROM nations ORDER BY id');
  const [history] = await c.query(
    'SELECT nation_id,phase FROM discord_nation_resources ORDER BY nation_id',
  );
  return { nations, history };
};

test(
  'Phase 6A real MySQL reconciliation protocol (no external I/O)',
  { timeout: 120000 },
  async (t) => {
    const owner = await openDatabaseConnection(cfg);
    const backend = createDatabasePool(backendCfg),
      worker = createDatabasePool(workerCfg);
    let clean = false;
    const target = async (service = 'minecraft') => {
      const [[row]] = await owner.execute('SELECT * FROM integration_targets WHERE service=?', [
        service,
      ]);
      return row;
    };
    const jobs = async () => {
      const [rows] = await owner.query(
        'SELECT id,state,kind,service,claim_id,claim_until,error_code,attempts,next_attempt_at FROM integration_outbox ORDER BY id',
      );
      return rows;
    };
    const enable = async (mode = 'managed', service = 'minecraft') =>
      owner.execute('UPDATE integration_targets SET mode=? WHERE service=?', [mode, service]);
    const enqueue = (changed = false, service = 'minecraft') =>
      transaction(backend, (c) => enqueueReconciliation(c, service, changed, trace()));
    const reset = async () => {
      // This is a separate fixture-only database, never the website lab.
      await owner.query('DELETE FROM integration_outbox');
      await owner.query(
        "UPDATE integration_targets SET mode='disabled',desired_revision=0,applied_revision=NULL,applied_generation=NULL,observed_at=NULL,agent_instance_id=NULL,firewall_observed_leases=NULL,next_attempt_at=NULL,last_success_at=NULL,last_error_code=NULL",
      );
    };
    const due = async () =>
      owner.query(
        "UPDATE integration_outbox SET next_attempt_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) WHERE state='pending'",
      );
    const snapshot = (claim) => loadPassSnapshot(worker, claim, readData);
    try {
      // Fail closed if pointed at a populated or enabled lab. A previous aborted
      // run needs explicit inspection or recreation of this separate lab volume.
      const [[guard]] = await owner.query(
        "SELECT (SELECT COUNT(*) FROM users)+(SELECT COUNT(*) FROM nations)+(SELECT COUNT(*) FROM discord_nation_resources)+(SELECT COUNT(*) FROM integration_outbox)+(SELECT COUNT(*) FROM integration_targets WHERE mode<>'disabled' OR desired_revision<>0 OR applied_revision IS NOT NULL OR last_error_code IS NOT NULL) AS n",
      );
      assert.equal(Number(guard.n), 0, 'Use a fresh, dedicated 6A lab');
      clean = true;
      await t.test('disabled lane makes no claim or observation request', async () => {
        await enqueue(true);
        assert.equal(await claimReconciliation(worker, 'minecraft'), null);
        assert.equal(await requestObservation(backend, 'minecraft', trace()), false);
        assert.equal((await jobs())[0].state, 'pending');
        await reset();
      });
      await t.test(
        'bounded explicit claims; one active executor per lane; separate lane independence',
        async () => {
          await enable();
          await enable('managed', 'discord');
          for (let i = 0; i < 3; i++) await enqueue(i === 0);
          await enqueue(true, 'discord');
          const [a, b] = await Promise.all([
            claimReconciliation(worker, 'minecraft', 2),
            claimReconciliation(worker, 'minecraft', 2),
          ]);
          const claim = a ?? b;
          assert.ok(claim);
          assert.ok(a === null || b === null);
          assert.equal(claim.jobs.length, 2);
          assert.equal(claim.jobs[0].revision, '1');
          assert.equal(claim.jobs[0].attempts, 1);
          const other = await claimReconciliation(worker, 'discord');
          assert.ok(other);
          assert.equal(other.jobs.length, 1);
          assert.equal(
            await finishPass(worker, other, await snapshot(other), { kind: 'verified' }),
            'done',
          );
          const fixed = await snapshot(claim);
          assert.ok(fixed);
          assert.equal(fixed.revision, '1');
          assert.match(fixed.now, /\.\d{6}$/);
          assert.deepEqual(fixed.data, { nations: [], history: [] });
          assert.equal(await snapshotStillCurrent(worker, claim, fixed), true);
          const prior = (await jobs()).find((j) => j.id === claim.jobs[0].id).claim_until;
          await new Promise((r) => setTimeout(r, 20));
          assert.equal(await renewClaim(worker, claim), true);
          assert.ok((await jobs()).find((j) => j.id === claim.jobs[0].id).claim_until > prior);
          // Same-revision work arriving in flight must not be swallowed.
          await enqueue(false);
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'done');
          const rows = await jobs();
          assert.equal(
            rows.filter((j) => j.service === 'minecraft' && j.state === 'done').length,
            2,
          );
          assert.equal(
            rows.filter((j) => j.service === 'minecraft' && j.state === 'pending').length,
            2,
          );
          const applied = await target();
          assert.equal(applied.applied_revision, '1');
          assert.equal(applied.observed_at, fixed.now);
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'lost');
          await reset();
        },
      );
      await t.test('late lower-ID commit is not covered by an earlier claim', async () => {
        await enable();
        // Deliberately bypass producer lock on the older INSERT to model a delayed
        // transaction. This is synthetic, not an alternative producer protocol.
        const delayed = await openDatabaseConnection(cfg);
        try {
          await delayed.beginTransaction();
          await delayed.execute(
            "INSERT INTO integration_outbox(service,kind,revision,payload,origin_trace_id) VALUES('minecraft','reconcile',0,JSON_OBJECT(),?)",
            [trace()],
          );
          await enqueue(false);
          const claim = await claimReconciliation(worker, 'minecraft');
          assert.ok(claim);
          assert.equal(claim.jobs.length, 1);
          const fixed = await snapshot(claim);
          assert.ok(fixed);
          await delayed.commit();
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'done');
          const [older, newer] = await jobs();
          assert.ok(BigInt(older.id) < BigInt(newer.id));
          assert.equal(older.state, 'pending');
          assert.equal(newer.state, 'done');
        } finally {
          await delayed.end();
        }
        await reset();
      });
      await t.test(
        'revision change prevents stale certification; unchanged observation is separate',
        async () => {
          await enable();
          await enqueue(true);
          const claim = await claimReconciliation(worker, 'minecraft');
          const fixed = await snapshot(claim);
          await enqueue(true);
          assert.equal(await snapshotStillCurrent(worker, claim, fixed), false);
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'pending');
          assert.equal((await target()).applied_revision, null);
          assert.ok((await jobs()).every((j) => j.state === 'pending'));
          await due();
          const later = await claimReconciliation(worker, 'minecraft');
          const fresh = await snapshot(later);
          assert.equal(fresh.revision, '2');
          assert.equal(await finishPass(worker, later, fresh, { kind: 'verified' }), 'done');
          assert.equal((await target()).applied_revision, '2');
          await reset();
        },
      );
      await t.test('generation and mode changes invalidate certification', async () => {
        await enable();
        await enqueue(true);
        const claim = await claimReconciliation(worker, 'minecraft');
        const fixed = await snapshot(claim);
        const [[old]] = await owner.query('SELECT generation FROM deployment_state WHERE id=1');
        try {
          await owner.execute('UPDATE deployment_state SET generation=? WHERE id=1', [
            randomBytes(16),
          ]);
          assert.equal(await snapshotStillCurrent(worker, claim, fixed), false);
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'pending');
          assert.equal((await target()).applied_revision, null);
        } finally {
          await owner.execute('UPDATE deployment_state SET generation=? WHERE id=1', [
            old.generation,
          ]);
        }
        await due();
        const second = await claimReconciliation(worker, 'minecraft');
        const snap = await snapshot(second);
        await enable('observe');
        assert.equal(await finishPass(worker, second, snap, { kind: 'verified' }), 'pending');
        assert.equal((await target()).applied_revision, null);
        await reset();
      });
      await t.test('observe-only completion never certifies desired state', async () => {
        await enable('observe');
        await enqueue(true);
        const claim = await claimReconciliation(worker, 'minecraft');
        const fixed = await snapshot(claim);
        assert.equal(fixed.mode, 'observe');
        assert.equal(await finishPass(worker, claim, fixed, { kind: 'observed' }), 'done');
        assert.equal((await target()).applied_revision, null);
        await reset();
      });
      await t.test('external lane backoff persists and new work cannot bypass it', async () => {
        await enable();
        await enqueue(true);
        const claim = await claimReconciliation(worker, 'minecraft');
        const fixed = await snapshot(claim);
        await enqueue(true); // revision changes while failed remote call is in flight
        assert.equal(
          await finishPass(worker, claim, fixed, {
            kind: 'retry',
            code: 'RATE_LIMITED',
            delaySeconds: 900,
            laneBackoff: true,
          }),
          'pending',
        );
        const lane = await target();
        assert.equal(lane.last_error_code, 'RATE_LIMITED');
        assert.ok(lane.next_attempt_at);
        const [[remaining]] = await owner.query(
          "SELECT TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(6),next_attempt_at) AS seconds FROM integration_targets WHERE service='minecraft'",
        );
        assert.ok(Number(remaining.seconds) >= 895);
        await enqueue(false);
        await due();
        assert.equal(await claimReconciliation(worker, 'minecraft'), null);
        await enable('managed', 'discord');
        await enqueue(true, 'discord');
        assert.ok(await claimReconciliation(worker, 'discord'));
        await reset();
      });
      await t.test(
        'partial pass retains claims without certifying, local retry does not block lane',
        async () => {
          await enable();
          await enqueue(true);
          const first = await claimReconciliation(worker, 'minecraft');
          const fixed = await snapshot(first);
          assert.equal(
            await finishPass(worker, first, fixed, {
              kind: 'retry',
              code: 'PARTIAL_READ',
              delaySeconds: 600,
              laneBackoff: false,
            }),
            'pending',
          );
          assert.equal((await target()).applied_revision, null);
          assert.equal((await target()).next_attempt_at, null);
          await enqueue(false);
          const next = await claimReconciliation(worker, 'minecraft');
          assert.ok(next);
          assert.equal(next.jobs.length, 1);
          assert.notEqual(next.jobs[0].id, first.jobs[0].id);
          await reset();
        },
      );
      await t.test(
        'expired ownership cannot renew or finalize; recovery needs disabled and confirmed stopped',
        async () => {
          await enable();
          await enqueue(true);
          const claim = await claimReconciliation(worker, 'minecraft');
          const fixed = await snapshot(claim);
          await owner.execute(
            'UPDATE integration_outbox SET claim_until=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) WHERE claim_id=?',
            [claim.id],
          );
          assert.equal(await renewClaim(worker, claim), false);
          assert.equal(await snapshotStillCurrent(worker, claim, fixed), false);
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'lost');
          assert.equal(await claimReconciliation(worker, 'minecraft'), null);
          await assert.rejects(recoverExpiredClaims(worker, 'minecraft', true), /Disable lane/);
          await enable('disabled');
          await assert.rejects(recoverExpiredClaims(worker, 'minecraft', false), /not confirmed/);
          assert.equal(await recoverExpiredClaims(worker, 'minecraft', true), 1);
          await enable();
          const next = await claimReconciliation(worker, 'minecraft');
          assert.ok(next);
          assert.notEqual(next.id, claim.id);
          assert.equal(next.jobs[0].attempts, 2);
          assert.equal(await finishPass(worker, claim, fixed, { kind: 'verified' }), 'lost');
          await reset();
        },
      );
      await t.test(
        'periodic coalesces only unclaimed due requests; one-time tasks remain untouched',
        async () => {
          await enable('managed', 'discord');
          assert.equal(await requestObservation(backend, 'discord', trace(), true), true);
          assert.equal(await requestObservation(backend, 'discord', trace(), true), false);
          const claim = await claimReconciliation(worker, 'discord');
          assert.ok(claim);
          assert.equal(await requestObservation(backend, 'discord', trace(), true), true);
          assert.equal(await requestObservation(backend, 'discord', trace()), true);
          assert.equal((await target('discord')).desired_revision, '0');
          await owner.execute(
            "INSERT INTO integration_outbox(service,kind,revision,payload,origin_trace_id) VALUES('discord','whitelist_role',NULL,JSON_OBJECT(),?)",
            [trace()],
          );
          assert.equal(
            await finishPass(worker, claim, await snapshot(claim), { kind: 'verified' }),
            'done',
          );
          const more = await claimReconciliation(worker, 'discord');
          assert.equal(more.jobs.length, 2);
          assert.equal(
            await finishPass(worker, more, await snapshot(more), { kind: 'verified' }),
            'done',
          );
          assert.equal((await jobs()).find((j) => j.kind === 'whitelist_role').state, 'pending');
          await reset();
        },
      );
      await t.test(
        'mock pass orchestration, mode gate, and change between verification and commit',
        async () => {
          let remoteCalls = 0;
          const adapter = {
            readDesired: readData,
            execute: async (context) => {
              remoteCalls++;
              await context.beforeRead();
              assert.match(context.traceId, /^[a-f0-9]{32}$/);
              if (context.snapshot.mode === 'observe') {
                await assert.rejects(context.beforeMutation(), /managed mode/);
                return { kind: 'observed' };
              }
              await context.beforeMutation();
              // Model a new authoritative change after a successful external effect,
              // before its result can be finalized. No database lock spans this call.
              await enqueue(true);
              return { kind: 'verified' };
            },
          };
          await enqueue(true);
          assert.equal(await runLaneOnce(worker, 'minecraft', adapter), 'idle');
          assert.equal(remoteCalls, 0);
          await enable('observe');
          assert.equal(await runLaneOnce(worker, 'minecraft', adapter), 'done');
          assert.equal(remoteCalls, 1);
          assert.equal((await target()).applied_revision, null);
          await enable();
          await enqueue(false);
          assert.equal(await runLaneOnce(worker, 'minecraft', adapter), 'pending');
          assert.equal(remoteCalls, 2);
          assert.equal((await target()).applied_revision, null);
          await reset();
          await enable();
          await enqueue(true);
          assert.equal(
            await runLaneOnce(worker, 'minecraft', {
              readDesired: async () => {
                throw new Error('synthetic snapshot failure');
              },
              execute: async () => {
                throw new Error('must not run');
              },
            }),
            'pending',
          );
          assert.equal((await jobs())[0].state, 'pending');
          assert.equal((await target()).applied_revision, null);
          await reset();
        },
      );
      await t.test('retry bounds and unsupported firewall certification', async () => {
        assert.equal(
          retryDelay(1, 0, () => 0),
          2,
        );
        assert.equal(
          retryDelay(100, 0, () => 0.99),
          300,
        );
        assert.equal(
          retryDelay(3, 900, () => 0),
          900,
        );
        assert.throws(() => retryDelay(0));
        await assert.rejects(claimReconciliation(worker, 'firewall'), /Unsupported/);
      });
    } finally {
      try {
        if (clean) await reset();
      } finally {
        await Promise.all([owner.end(), backend.end(), worker.end()]);
      }
    }
  },
);
