import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { loadSecret } from '@rep/common';
import {
  loadDatabaseConfig,
  createDatabasePool,
  transaction,
  enqueueReconciliation,
} from '@rep/database';
import {
  DiscordRest,
  DiscordProvisioner,
  DiscordFailure,
  snowflake,
  marker,
} from '@rep/integrations';
import { provisionOne } from '../apps/worker/dist/reconcile/discord-intents.js';
import { runLaneOnce } from '../apps/worker/dist/reconcile/pass.js';
import { requestObservation } from '../apps/worker/dist/reconcile/store.js';
const config = loadDatabaseConfig();
if (
  process.env.REP_PHASE6C_LAB !== '1' ||
  process.env.REP_MODE !== 'test' ||
  config.host !== 'mysql' ||
  config.database !== 'repphase2test' ||
  config.port !== 3306 ||
  config.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab configuration');
const guild = snowflake(process.env.REP_DC_GUILD),
  category = snowflake(process.env.REP_DC_CATEGORY);
const owner = createDatabasePool(config);
const account = (user, key) =>
  createDatabasePool(
    loadDatabaseConfig({ ...process.env, REP_DB_USER: user, REP_DB_PASSWORD: loadSecret(key) }),
  );
const worker = account('rep_worker', 'PHASE2_WORKER_PASSWORD'),
  producer = account('rep_backend', 'PHASE2_BACKEND_PASSWORD');
const action = process.argv[2];
const readFixture = async (c) => {
  const [rows] = await c.query('SELECT id,identifier FROM nations ORDER BY id');
  if (rows.length !== 1 || rows[0]?.identifier !== 'rep_dc_lab')
    throw new Error('Expected exactly one synthetic lab nation');
  return Number(rows[0].id);
};
const status = async () => {
  const [resources] = await owner.query(
    'SELECT nation_id,identifier,phase,role_id,text_channel_id,voice_channel_id FROM discord_nation_resources',
  );
  const [intents] = await owner.query(
    'SELECT kind,nonce,state,resource_id FROM discord_resource_intents ORDER BY id',
  );
  const [[target]] = await owner.query(
    "SELECT mode,desired_revision,applied_revision,next_attempt_at,last_error_code FROM integration_targets WHERE service='discord'",
  );
  console.log(JSON.stringify({ resources, intents, target }, null, 2));
};
try {
  if (action === 'seed') {
    await transaction(owner, async (c) => {
      const [nations] = await c.query('SELECT id,identifier FROM nations');
      if (nations.length === 0) {
        const [[counts]] = await c.query(
          'SELECT (SELECT COUNT(*) FROM users) AS users,(SELECT COUNT(*) FROM discord_nation_resources) AS resources',
        );
        if (Number(counts.users) !== 0 || Number(counts.resources) !== 0)
          throw new Error('Lab not empty');
        const [u] = await c.execute("INSERT INTO users (username) VALUES ('Lab_Discord')");
        const [n] = await c.execute(
          "INSERT INTO nations (identifier,display_name,leader_id,color,invite_only) VALUES ('rep_dc_lab','REP Discord Lab',?,'dark_red',1)",
          [u.insertId],
        );
        await c.execute('UPDATE users SET nation_id=? WHERE id=?', [n.insertId, u.insertId]);
        await c.execute(
          "INSERT INTO discord_nation_resources (nation_id,identifier,phase) VALUES (?,'rep_dc_lab','provisioning')",
          [n.insertId],
        );
        await enqueueReconciliation(c, 'discord', true, randomBytes(16));
      } else await readFixture(c);
      await c.execute("UPDATE integration_targets SET mode='managed' WHERE service='discord'");
    });
    console.log('Synthetic nation ready. No Discord operations have been performed.');
  } else if (action === 'status') await status();
  else if (action === 'disable') {
    await owner.query("UPDATE integration_targets SET mode='disabled' WHERE service='discord'");
    console.log('Discord lab disabled. External resources retained.');
  } else if (action === 'step') {
    const kind = process.argv[3],
      lost = process.argv[4] === 'lost';
    if (!['role', 'text', 'voice'].includes(kind) || process.argv.length > (lost ? 5 : 4))
      throw new Error('Specify role, text or voice, optionally lost');
    const token = readFileSync(0, 'utf8').trim();
    const rest = new DiscordRest(token);
    await readFixture(owner);
    await requestObservation(producer, 'discord', randomBytes(16), true);
    const result = await runLaneOnce(worker, 'discord', {
      readDesired: async (c) => ({ id: await readFixture(c) }),
      execute: async (ctx) => {
        if (ctx.snapshot.mode !== 'managed')
          return {
            kind: 'retry',
            code: 'DISCORD_MANAGED_REQUIRED',
            delaySeconds: 5,
            laneBackoff: false,
          };
        const port = new DiscordProvisioner(rest, guild, category, ctx);
        try {
          await port.preflight();
          const id = await provisionOne(
            worker,
            port,
            ctx.snapshot.data.id,
            kind,
            ctx.snapshot.generation,
            ctx.beforeMutation,
            (i) => console.log('Durable intent marker:', marker(i)),
            lost,
          );
          console.log('Resource ID recorded and safe initial state verified:', id);
          return {
            kind: 'retry',
            code: 'DISCORD_PROVISIONED_NOT_RECONCILED',
            delaySeconds: Math.max(2, rest.retrySeconds),
            laneBackoff: true,
          };
        } catch (error) {
          const code =
            error instanceof DiscordFailure ? error.code : 'DISCORD_PROVISION_INTERRUPTED';
          const delay = error instanceof DiscordFailure ? error.retrySeconds : 5;
          console.error('Provisioning not completed:', code);
          return {
            kind: 'retry',
            code,
            delaySeconds: Math.max(2, delay, rest.retrySeconds),
            laneBackoff: true,
          };
        }
      },
    });
    console.log(
      'One-shot result:',
      result,
      '(no applied revision certification in this checkpoint)',
    );
    await status();
  } else throw new Error('Unknown lab action');
} catch (error) {
  console.error(error instanceof DiscordFailure ? error.code : 'DISCORD_LAB_FAILURE');
  process.exitCode = 1;
} finally {
  await Promise.all([owner.end(), worker.end(), producer.end()]);
}
