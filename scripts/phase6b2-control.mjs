import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadSecret } from '@rep/common';
import { loadDatabaseConfig, createDatabasePool, consistentSnapshot } from '@rep/database';
import { RconClient, parsePlayers } from '@rep/integrations';
import { readScoreboard } from '../apps/worker/dist/reconcile/scoreboard.js';
import {
  freshScoreboard,
  minecraftAdapter,
  readDesiredTeams,
} from '../apps/worker/dist/reconcile/minecraft.js';
import { project, planTeams } from '../apps/worker/dist/reconcile/minecraft-plan.js';
import { requestObservation } from '../apps/worker/dist/reconcile/store.js';
import { runLaneOnce } from '../apps/worker/dist/reconcile/pass.js';
const base = loadDatabaseConfig();
if (
  process.env.REP_PHASE6B2_LAB !== '1' ||
  process.env.REP_PHASE6B_LAB !== '1' ||
  process.env.REP_MODE !== 'test' ||
  base.host !== 'mysql' ||
  base.database !== 'repphase2test' ||
  base.port !== 3306 ||
  base.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab configuration');
const path = '/rep-mc/world/data/minecraft/scoreboard.dat';
const action = process.argv[2];
if (action === 'inspect') {
  const board = await readScoreboard(path);
  console.log('Persisted snapshot only; not live verification.');
  console.log(
    JSON.stringify(
      board.teams.map((t) => ({
        id: t.id,
        display: t.display,
        color: t.color,
        members: t.members.length,
        unmanaged: t.unmanaged,
      })),
      null,
      2,
    ),
  );
  console.log('Objectives:', board.objectives.length);
} else if (action === 'probe' || action === 'apply' || action === 'plan') {
  const worker = createDatabasePool(
    loadDatabaseConfig({
      ...process.env,
      REP_DB_USER: 'rep_worker',
      REP_DB_PASSWORD: loadSecret('PHASE2_WORKER_PASSWORD'),
    }),
  );
  const producer = createDatabasePool(
    loadDatabaseConfig({
      ...process.env,
      REP_DB_USER: 'rep_backend',
      REP_DB_PASSWORD: loadSecret('PHASE2_BACKEND_PASSWORD'),
    }),
  );
  const rcon = new RconClient({
    host: 'minecraft',
    port: 25575,
    password: loadSecret('REP_MC_RCON_PASSWORD'),
    timeoutMs: 10000,
    concurrency: 1,
  });
  const requireManaged = async () => {
    const [[row]] = await worker.query(
      "SELECT mode FROM integration_targets WHERE service='minecraft'",
    );
    if (row?.mode !== 'managed') throw new Error('Select managed mode in the disposable lab');
  };
  const report = (marker) => console.log('Temporary verification objective:', marker);
  try {
    await requireManaged();
    if (action === 'plan') {
      // Advisory preview only. No marker, save, cache refresh or outbox write.
      const desired = await consistentSnapshot(worker, readDesiredTeams);
      await requireManaged();
      const wanted = project(desired, parsePlayers(await rcon.command('list uuids')));
      const board = await readScoreboard(path);
      console.log('ADVISORY PREVIEW from persisted file; actual apply reads fresh state.');
      console.log('Unresolved names:', wanted.unresolved);
      if (wanted.unresolved) {
        process.exitCode = 1;
      } else
        console.log(
          JSON.stringify(
            planTeams(board, wanted).map((o) => o.command),
            null,
            2,
          ),
        );
    } else if (action === 'probe') {
      // No competing executor or manual team edits during this controlled probe.
      const signal = AbortSignal.timeout(90000),
        b = { signal, beforeRead: requireManaged, beforeMutation: requireManaged };
      const id = 'repprobe_' + randomBytes(5).toString('hex'),
        label = 'REP Probe ' + id,
        holder = 'Lab' + randomBytes(6).toString('hex');
      console.log('Synthetic probe team:', id);
      const command = async (cmd, prefix) => {
        await requireManaged();
        const response = await rcon.command(cmd, signal);
        assert.ok(response.startsWith(prefix), 'Unexpected command feedback');
      };
      await command(`team add ${id} ${JSON.stringify({ text: label })}`, 'Created team ');
      await command(`team modify ${id} color dark_red`, 'Updated the color for team ');
      await command(`team modify ${id} friendlyFire false`, 'Disabled friendly fire for team ');
      await command(`team join ${id} ${holder}`, 'Added ');
      const before = await freshScoreboard(rcon, path, b, report);
      const team = before.teams.find((t) => t.id === id);
      assert.ok(team);
      assert.equal(team.display, label);
      assert.equal(team.color, 'dark_red');
      assert.deepEqual(team.members, [holder]);
      assert.match(team.unmanaged, /AllowFriendlyFire/);
      console.log(
        'Canonical ID, display name, color, offline membership and unmanaged property: PASS',
      );
      await command(
        `team modify ${id} displayName ${JSON.stringify({ text: 'REP Updated 🟦' })}`,
        'Updated the name of team ',
      );
      await command(`team leave ${holder}`, 'Removed ');
      const updated = (await freshScoreboard(rcon, path, b, report)).teams.find((t) => t.id === id);
      assert.ok(updated);
      assert.equal(updated.display, 'REP Updated 🟦');
      assert.deepEqual(updated.members, []);
      assert.equal(updated.unmanaged, team.unmanaged);
      console.log('Fresh modified UTF-8 label, removal and retained property: PASS');
      await command(`team remove ${id}`, 'Removed team ');
      assert.ok(!(await freshScoreboard(rcon, path, b, report)).teams.some((t) => t.id === id));
      console.log('Synthetic team cleanup and fresh readback: PASS');
    } else {
      // Explicitly requested one-shot reconciliation; never start a loop.
      await requestObservation(producer, 'minecraft', randomBytes(16));
      const result = await runLaneOnce(
        worker,
        'minecraft',
        minecraftAdapter(worker, rcon, path, report, true),
      );
      const [[target]] = await worker.query(
        "SELECT mode,desired_revision,applied_revision,last_error_code FROM integration_targets WHERE service='minecraft'",
      );
      const [[pending]] = await worker.query(
        "SELECT COUNT(*) AS n FROM integration_outbox WHERE service='minecraft' AND kind='reconcile' AND state IN ('pending','running','blocked')",
      );
      console.log(
        'One-shot result:',
        result,
        JSON.stringify(target),
        'remaining reconciliation jobs:',
        String(pending.n),
      );
      if (result !== 'done') process.exitCode = 1;
    }
  } finally {
    await Promise.all([worker.end(), producer.end()]);
  }
} else throw new Error('Unknown lab action');
