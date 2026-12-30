import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadSecret } from '@rep/common';
import { loadDatabaseConfig, openDatabaseConnection } from '@rep/database';
import { RconClient, VanillaMinecraft } from '@rep/integrations';
const db = loadDatabaseConfig();
if (
  process.env.REP_PHASE6B_LAB !== '1' ||
  process.env.REP_MODE !== 'test' ||
  db.host !== 'mysql' ||
  db.database !== 'repphase2test' ||
  db.port !== 3306 ||
  db.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab configuration');
const action = process.argv[2];
if (action === 'mode') {
  const c = await openDatabaseConnection(db);
  try {
    const mode = process.argv[3];
    if (!['disabled', 'observe', 'managed'].includes(mode))
      throw new Error('Specify disabled, observe or managed');
    await c.execute("UPDATE integration_targets SET mode=? WHERE service='minecraft'", [mode]);
    console.log('Minecraft lab mode:', mode);
  } finally {
    await c.end();
  }
} else if (action === 'canary') {
  const policy = async (mutation) => {
    const c = await openDatabaseConnection(db);
    try {
      const [rows] = await c.query(
        "SELECT mode FROM integration_targets WHERE service='minecraft'",
      );
      return rows[0]?.mode === 'managed' || (!mutation && rows[0]?.mode === 'observe');
    } finally {
      await c.end();
    }
  };
  if (!(await policy(true))) throw new Error('Canary requires managed mode');
  const mc = new VanillaMinecraft(
    new RconClient({
      host: 'minecraft',
      port: 25575,
      password: loadSecret('REP_MC_RCON_PASSWORD'),
    }),
    'https://localhost:8443',
    policy,
  );
  const signal = AbortSignal.timeout(10000),
    player = await mc.resolveOnline(process.argv[3] ?? '', signal);
  if (!player) throw new Error('Test player not online');
  const token = randomBytes(32).toString('base64url');
  // Not persisted or usable as a website credential; this synthetic canary is safe to inspect.
  assert.equal(await mc.deliver(player.uuid, token, 'verify_mc', signal), 'accepted');
  console.log('Synthetic canary (not a credential):', token);
} else if (action === 'probe') {
  const password = loadSecret('REP_MC_RCON_PASSWORD');
  const client = new RconClient({ host: 'minecraft', port: 25575, password, timeoutMs: 8000 });
  const mc = new VanillaMinecraft(client, 'https://localhost:8443', async () => true);
  const status = await mc.status();
  assert.equal(status.status, 'online');
  console.log('Actual RCON status: PASS; online player count:', status.playerCount);
  assert.equal((await mc.players()).length, status.playerCount);
  console.log('Actual list uuids parsing: PASS (keep player list stable during probe)');
  const wrong = new RconClient({
    host: 'minecraft',
    port: 25575,
    password: password === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64),
  });
  await assert.rejects(wrong.command('list'), { code: 'AUTH' });
  console.log('Wrong RCON credential rejected: PASS');
  // Disposable synthetic team only. Demonstrates label versus actual ID without
  // attempting to infer identifiers from arbitrary server output.
  const suffix = randomBytes(5).toString('hex'),
    id = 'rep_lab_' + suffix,
    label = 'REP Lab ' + suffix;
  let created = false;
  try {
    const result = await client.command(`team add ${id} ${JSON.stringify({ text: label })}`);
    assert.equal(result, `Created team [${label}]`);
    created = true;
    const list = await client.command('team list');
    assert.ok(list.includes(`[${label}]`));
    assert.ok(!list.includes(`[${id}]`));
    assert.equal(
      await client.command(`team list ${id}`),
      `There are no members on team [${label}]`,
    );
    console.log('Team listing exposes display label, not canonical identifier: PASS');
    // Long response from a harmless command. Record whether actual server produced >4096 bytes.
    const help = await client.command('help');
    console.log('Actual help response bytes:', Buffer.byteLength(help));
  } finally {
    if (created) {
      const result = await client.command(`team remove ${id}`);
      assert.equal(result, `Removed team [${label}]`);
      console.log('Synthetic team removed.');
    } else console.log('If create outcome ambiguous, inspect disposable team marker:', id);
  }
} else throw new Error('Unknown Minecraft lab action');
