import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { loadSecret } from '@rep/common';
import { loadDatabaseConfig, createDatabasePool, transaction, binaryToUuid } from '@rep/database';
import { DiscordFailure } from '@rep/integrations';
import { provisionOne } from '../../apps/worker/dist/reconcile/discord-intents.js';
const cfg = loadDatabaseConfig();
if (
  process.env.REP_PHASE6C_TEST !== '1' ||
  process.env.REP_MODE !== 'test' ||
  cfg.host !== 'mysql' ||
  cfg.database !== 'repphase2test' ||
  cfg.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab database');
test('durable intent, lost response, no duplicate creation, retirement and generation checks', async () => {
  const owner = createDatabasePool(cfg),
    worker = createDatabasePool(
      loadDatabaseConfig({
        ...process.env,
        REP_DB_USER: 'rep_worker',
        REP_DB_PASSWORD: loadSecret('PHASE2_WORKER_PASSWORD'),
      }),
    );
  let uid, nid;
  try {
    const suffix = randomBytes(5).toString('hex');
    await transaction(owner, async (c) => {
      const [u] = await c.execute('INSERT INTO users (username) VALUES (?)', ['LabDC_' + suffix]);
      uid = u.insertId;
      const [n] = await c.execute(
        "INSERT INTO nations (identifier,leader_id,color,invite_only) VALUES (?,?,'dark_red',1)",
        ['labdc_' + suffix, uid],
      );
      nid = n.insertId;
      await c.execute('UPDATE users SET nation_id=? WHERE id=?', [nid, uid]);
      await c.execute(
        "INSERT INTO discord_nation_resources (nation_id,identifier,phase) VALUES (?,?,'provisioning')",
        [nid, 'labdc_' + suffix],
      );
    });
    const [[g]] = await owner.query('SELECT generation FROM deployment_state WHERE id=1');
    const generation = binaryToUuid(g.generation);
    let creates = 0,
      recoveries = 0,
      verifies = 0,
      known = null,
      retire = false;
    const port = {
      async create(i) {
        creates++;
        const [[r]] = await owner.execute(
          'SELECT state FROM discord_resource_intents WHERE nonce=?',
          [i.nonce],
        );
        assert.equal(r.state, 'attempted');
        known = i;
        if (retire)
          await owner.execute(
            "UPDATE discord_nation_resources SET phase='retiring' WHERE nation_id=?",
            [nid],
          );
        return i.kind === 'role' ? '123456789012345678' : '123456789012345679';
      },
      async recover(i) {
        recoveries++;
        assert.equal(i.nonce, known.nonce);
        return recoveries === 1 ? null : '123456789012345678';
      },
      async verify() {
        verifies++;
      },
    };
    const run = (kind, lost = false, gen = generation) =>
      provisionOne(
        worker,
        port,
        nid,
        kind,
        gen,
        async () => {},
        () => {},
        lost,
      );
    await assert.rejects(run('role', true), { code: 'DISCORD_SIMULATED_LOST' });
    const [[attempted]] = await owner.execute(
      "SELECT state,resource_id FROM discord_resource_intents WHERE nation_id=? AND kind='role'",
      [nid],
    );
    assert.equal(attempted.state, 'attempted');
    assert.equal(attempted.resource_id, null);
    await assert.rejects(run('role'), { code: 'DISCORD_INTENT_UNRESOLVED' });
    assert.equal(creates, 1);
    assert.equal(await run('role'), '123456789012345678');
    assert.equal(creates, 1);
    assert.equal(await run('role'), '123456789012345678');
    assert.equal(creates, 1);
    assert.equal(verifies, 1);
    const [[resolved]] = await owner.execute(
      "SELECT state,resource_id FROM discord_resource_intents WHERE nation_id=? AND kind='role'",
      [nid],
    );
    assert.equal(resolved.state, 'resolved');
    assert.equal(resolved.resource_id, '123456789012345678');
    const [[r]] = await owner.execute(
      'SELECT role_id FROM discord_nation_resources WHERE nation_id=?',
      [nid],
    );
    assert.equal(r.role_id, resolved.resource_id);
    await assert.rejects(run('text', false, '00000000-0000-4000-8000-000000000000'), {
      code: 'DISCORD_GENERATION_CHANGED',
    });
    assert.equal(creates, 1);
    retire = true;
    assert.equal(await run('text'), '123456789012345679');
    const [[retired]] = await owner.execute(
      'SELECT phase,text_channel_id FROM discord_nation_resources WHERE nation_id=?',
      [nid],
    );
    assert.equal(retired.phase, 'retiring');
    assert.equal(retired.text_channel_id, '123456789012345679');
    await assert.rejects(run('voice'), { code: 'DISCORD_RESOURCE_RETIRED' });
    assert.equal(creates, 2);
  } finally {
    try {
      if (nid !== undefined)
        await transaction(owner, async (c) => {
          await c.execute('DELETE FROM discord_resource_intents WHERE nation_id=?', [nid]);
          await c.execute('DELETE FROM discord_nation_resources WHERE nation_id=?', [nid]);
          await c.execute('UPDATE users SET nation_id=NULL WHERE id=?', [uid]);
          await c.execute('DELETE FROM nations WHERE id=?', [nid]);
          await c.execute('DELETE FROM users WHERE id=?', [uid]);
        });
    } finally {
      await Promise.all([worker.end(), owner.end()]);
    }
  }
});
