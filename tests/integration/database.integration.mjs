// Deliberately separate from Vitest. This suite mutates ONLY the isolated test database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  loadDatabaseConfig,
  createDatabasePool,
  openDatabaseConnection,
  transaction,
  consistentSnapshot,
  databaseNow,
  lockMutex,
  lockUsers,
  renewLease,
  enqueueReconciliation,
  migrate,
  uuidToBinary,
  ipv4ToBinary,
  recordMinecraftLogin,
  LoginEventConflict,
} from '@rep/database';

const config = loadDatabaseConfig();
if (
  process.env.REP_MODE !== 'test' ||
  config.database !== 'repphase2test' ||
  config.host !== 'mysql' ||
  config.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab DB');
const backendConfig = loadDatabaseConfig({
  ...process.env,
  REP_DB_USER: 'rep_backend',
  REP_DB_PASSWORD: process.env.PHASE2_BACKEND_PASSWORD,
});
const workerConfig = loadDatabaseConfig({
  ...process.env,
  REP_DB_USER: 'rep_worker',
  REP_DB_PASSWORD: process.env.PHASE2_WORKER_PASSWORD,
});
const directory = '/app/database/migrations';
const migration = () => migrate(config, { directory, lockSeconds: 0 });
const denied = (error) =>
  [
    'ER_TABLEACCESS_DENIED_ERROR',
    'ER_COLUMNACCESS_DENIED_ERROR',
    'ER_SPECIFIC_ACCESS_DENIED_ERROR',
    'ER_DBACCESS_DENIED_ERROR',
  ].includes(error.code);
const constraint = (error) =>
  [
    'ER_DUP_ENTRY',
    'ER_CHECK_CONSTRAINT_VIOLATED',
    'ER_NO_REFERENCED_ROW_2',
    'ER_ROW_IS_REFERENCED_2',
    'ER_DATA_TOO_LONG',
    'ER_WARN_DATA_OUT_OF_RANGE',
  ].includes(error.code);
const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
const trace = randomBytes(16);
const rollBack = Symbol('expected rollback');

// Test cases deliberately execute serially, with rollback of fixtures and cleanup of committed lab rows.
test('Phase 2 isolated MySQL acceptance', { timeout: 120000 }, async (t) => {
  const owner = await openDatabaseConnection(config);
  const backend = createDatabasePool(backendConfig);
  const worker = await openDatabaseConnection(workerConfig);
  const ids = [];
  const insertUser = async (connection, name) => {
    const [r] = await connection.execute('INSERT INTO users (username) VALUES (?)', [name]);
    return r.insertId;
  };
  const withRollback = async (fn) => {
    await assert.rejects(
      transaction(backend, async (c) => {
        await fn(c);
        throw rollBack;
      }),
      (err) => err === rollBack,
    );
  };
  try {
    await t.test('migration rerun, advisory lock, history and schema drift', async () => {
      assert.equal(await migration(), 'unchanged');
      await owner.execute('SELECT GET_LOCK(?,0)', ['rep_migrate:repphase2test']);
      try {
        await assert.rejects(migration(), /Migration lock unavailable/);
      } finally {
        await owner.execute('SELECT RELEASE_LOCK(?)', ['rep_migrate:repphase2test']);
      }
      const [[row]] = await owner.query(
        'SELECT checksum,applied_at,schema_digest FROM schema_migrations',
      );
      try {
        await owner.execute("UPDATE schema_migrations SET checksum=? WHERE version='001_initial'", [
          '0'.repeat(64),
        ]);
        await assert.rejects(migration(), /checksum mismatch/);
        await owner.execute(
          "UPDATE schema_migrations SET checksum=?,state='started',applied_at=NULL,schema_digest=NULL WHERE version='001_initial'",
          [row.checksum],
        );
        await assert.rejects(migration(), /Incomplete migration/);
      } finally {
        await owner.execute(
          "UPDATE schema_migrations SET checksum=?,state='completed',applied_at=?,schema_digest=? WHERE version='001_initial'",
          [row.checksum, row.applied_at, row.schema_digest],
        );
      }
      await owner.query('ALTER TABLE users ADD COLUMN lab_drift INT NULL');
      try {
        await assert.rejects(migration(), /Unexpected columns/);
      } finally {
        await owner.query('ALTER TABLE users DROP COLUMN lab_drift');
      }
      assert.equal(await migration(), 'unchanged');
    });
    await t.test('relational checks and rollback of circular membership creation', async () => {
      await withRollback(async (c) => {
        await lockMutex(c, 'membership');
        const a = await insertUser(c, `A_${suffix}`);
        const b = await insertUser(c, `B_${suffix}`);
        await lockUsers(c, [b, a]);
        await assert.rejects(insertUser(c, `a_${suffix}`), constraint);
        await assert.rejects(insertUser(c, 'x!'), constraint);
        const [n1] = await c.execute(
          "INSERT INTO nations (identifier,leader_id,color,invite_only) VALUES (?,?,'red',0)",
          [`a-${suffix}`, a],
        );
        const [n2] = await c.execute(
          "INSERT INTO nations (identifier,leader_id,color,invite_only) VALUES (?,?,'blue',1)",
          [`b-${suffix}`, b],
        );
        await c.execute('UPDATE users SET nation_id=? WHERE id=?', [n1.insertId, a]);
        await c.execute('UPDATE users SET nation_id=? WHERE id=?', [n2.insertId, b]);
        await assert.rejects(
          c.execute(
            "INSERT INTO nations(identifier,leader_id,color,invite_only) VALUES('bad',?,'red',0)",
            [a],
          ),
          constraint,
        );
        const [s] = await c.execute(
          "INSERT INTO states(nation_id,identifier,leader_id) VALUES (?,'state',?)",
          [n1.insertId, a],
        );
        await c.execute('UPDATE users SET state_id=? WHERE id=?', [s.insertId, a]);
        await assert.rejects(
          c.execute('UPDATE users SET state_id=? WHERE id=?', [s.insertId, b]),
          constraint,
        );
        await assert.rejects(
          c.execute('UPDATE users SET nation_id=NULL WHERE id=?', [a]),
          constraint,
        );
        await assert.rejects(c.execute('DELETE FROM users WHERE id=?', [a]), constraint);
        const uuid = randomBytes(16);
        await c.execute(
          "INSERT INTO minecraft_accounts(user_id,uuid,username) VALUES(?,?,'LabPlayer')",
          [a, uuid],
        );
        await assert.rejects(
          c.execute("INSERT INTO minecraft_accounts(user_id,uuid,username) VALUES(?,?,'Other')", [
            b,
            uuid,
          ]),
          constraint,
        );
        await c.execute(
          "INSERT INTO discord_accounts(user_id,discord_id,username) VALUES(?,'18446744073709551615','Lab')",
          [a],
        );
        await assert.rejects(
          c.execute(
            "INSERT INTO discord_accounts(user_id,discord_id,username) VALUES(?,'18446744073709551615','Other')",
            [b],
          ),
          constraint,
        );
        await assert.rejects(
          c.execute(
            "INSERT INTO discord_accounts(user_id,discord_id,username) VALUES(?,'18446744073709551616','Other')",
            [b],
          ),
          constraint,
        );
        await c.execute('INSERT INTO nation_join_requests(user_id,nation_id) VALUES(?,?)', [
          a,
          n2.insertId,
        ]);
        await assert.rejects(
          c.execute('INSERT INTO nation_join_requests(user_id,nation_id) VALUES(?,?)', [
            a,
            n1.insertId,
          ]),
          constraint,
        );
      });
      const [[count]] = await owner.execute(
        'SELECT COUNT(*) AS n FROM users WHERE username IN (?,?)',
        [`A_${suffix}`, `B_${suffix}`],
      );
      assert.equal(count.n, '0');
    });
    await t.test('membership mutex serializes independent database sessions', async () => {
      await owner.beginTransaction();
      try {
        await owner.query("SELECT name FROM domain_mutex WHERE name='membership' FOR UPDATE");
        await withRollback(async (c) => {
          await assert.rejects(
            c.query("SELECT name FROM domain_mutex WHERE name='membership' FOR UPDATE NOWAIT"),
            (error) => error.code === 'ER_LOCK_NOWAIT',
          );
        });
      } finally {
        await owner.rollback();
      }
      await withRollback((c) => lockMutex(c, 'membership'));
    });
    await t.test(
      'token lifecycle schema, history independent of website links, exact types',
      async () => {
        await withRollback(async (c) => {
          const id = await insertUser(c, `C_${suffix}`);
          const [[user]] = await c.execute(
            'SELECT password_hash,last_login_at,login_count,identity_revision FROM users WHERE id=?',
            [id],
          );
          assert.equal(user.password_hash, null);
          assert.equal(user.last_login_at, null);
          assert.equal(user.login_count, '0');
          assert.equal(user.identity_revision, '0');
          const now = await databaseNow(c);
          assert.match(now, /\.\d{6}$/);
          await assert.rejects(
            c.execute(
              'INSERT INTO sessions(token_hash,user_id,created_at,expires_at,auth_version) VALUES(?,?,?,?,0)',
              [randomBytes(32), id, now, now],
            ),
            constraint,
          );
          await c.execute(
            'INSERT INTO sessions(token_hash,user_id,expires_at,auth_version) VALUES(?,?,UTC_TIMESTAMP(6)+INTERVAL 1 DAY,0)',
            [randomBytes(32), id],
          );
          await c.execute(
            "INSERT INTO password_reset_tokens(user_id,token_hash,source,auth_version,identity_revision,expires_at) VALUES(?,?,'operator',0,0,UTC_TIMESTAMP(6)+INTERVAL 15 MINUTE)",
            [id, randomBytes(32)],
          );
          await c.execute('UPDATE users SET identity_revision=? WHERE id=?', [
            '9007199254740993',
            id,
          ]);
          const [[updated]] = await c.execute('SELECT identity_revision FROM users WHERE id=?', [
            id,
          ]);
          assert.equal(updated.identity_revision, '9007199254740993');
          const mcUuid = randomUUID();
          const uuid = uuidToBinary(mcUuid);
          const event = randomUUID();
          const data = {
            eventId: event,
            minecraftUuid: mcUuid,
            username: 'LabPlayer',
            ip: ipv4ToBinary('203.0.113.1'),
            loggedInAt: now,
          };
          assert.equal(await recordMinecraftLogin(c, data), 'inserted');
          assert.equal(
            await recordMinecraftLogin(c, {
              ...data,
              ip: Buffer.concat([Buffer.from('00000000000000000000ffff', 'hex'), data.ip]),
            }),
            'replayed',
          );
          await assert.rejects(
            recordMinecraftLogin(c, { ...data, username: 'Other' }),
            LoginEventConflict,
          );
          await c.execute(
            "INSERT INTO minecraft_accounts(user_id,uuid,username) VALUES(?,?,'LabPlayer')",
            [id, uuid],
          );
          const [linked] = await c.execute(
            'SELECT l.logged_in_at FROM minecraft_logins l JOIN minecraft_accounts a ON l.minecraft_uuid=a.uuid WHERE a.user_id=?',
            [id],
          );
          assert.equal(linked[0].logged_in_at, now);
          await c.execute('DELETE FROM users WHERE id=?', [id]);
          const [sessions] = await c.execute('SELECT user_id FROM sessions WHERE user_id=?', [id]);
          assert.equal(sessions.length, 0);
          const [events] = await c.execute(
            'SELECT event_id FROM minecraft_logins WHERE event_id=?',
            [event],
          );
          assert.equal(events.length, 1);
        });
      },
    );
    await t.test('worker and backend least privilege', async () => {
      await worker.query('SELECT id,nation_id,state_id FROM users');
      await worker.query('SELECT uuid,username FROM minecraft_accounts');
      await worker.query(
        'SELECT service,desired_revision,applied_revision FROM integration_targets',
      );
      await worker.beginTransaction();
      try {
        await worker.query(
          "UPDATE integration_targets SET observed_at=UTC_TIMESTAMP(6) WHERE service='discord'",
        );
      } finally {
        await worker.rollback();
      }
      for (const sql of [
        'SELECT password_hash FROM users',
        'SELECT * FROM sessions',
        'SELECT * FROM password_reset_tokens',
        'SELECT * FROM minecraft_logins',
        'UPDATE users SET nation_id=NULL WHERE id=0',
        "UPDATE integration_targets SET mode='managed' WHERE service='firewall'",
        "UPDATE integration_targets SET desired_revision=1 WHERE service='firewall'",
        "INSERT INTO integration_outbox(service,kind,revision,payload,origin_trace_id) VALUES('firewall','reconcile',0,JSON_OBJECT(),UNHEX(REPEAT('01',16)))",
      ])
        await assert.rejects(worker.query(sql), denied);
      await withRollback(async (c) => {
        await assert.rejects(
          c.query("UPDATE integration_targets SET applied_revision=0 WHERE service='firewall'"),
          denied,
        );
        await assert.rejects(
          c.query("UPDATE integration_targets SET mode='managed' WHERE service='firewall'"),
          denied,
        );
        await assert.rejects(c.query('DELETE FROM minecraft_logins WHERE id=0'), denied);
        await assert.rejects(c.query('UPDATE schema_migrations SET checksum=checksum'), denied);
      });
    });
    await t.test(
      'concurrent lease admission at one distinct address, shared renewal, atomic queue',
      async () => {
        // Lab only: refuse unexpected committed lease fixtures rather than touching them.
        const [[existing]] = await owner.query('SELECT COUNT(*) AS n FROM ip_access_leases');
        assert.equal(
          existing.n,
          '0',
          'Lab has pre-existing leases; inspect rather than erase them',
        );
        const [[initial]] = await owner.query(
          "SELECT desired_revision FROM integration_targets WHERE service='firewall'",
        );
        for (const label of ['D', 'E', 'F'])
          ids.push(await insertUser(owner, `${label}_${suffix}`));
        const address = [ipv4ToBinary('203.0.113.10'), ipv4ToBinary('203.0.113.11')];
        const grant = (id, ip) =>
          transaction(backend, async (c) => {
            await lockUsers(c, [id]);
            return renewLease(c, id, ip, trace, 1);
          });
        try {
          const settled = await Promise.allSettled([
            grant(ids[0], address[0]),
            grant(ids[1], address[1]),
          ]);
          const results = settled.map((result) => {
            if (result.status === 'rejected') throw result.reason;
            return result.value;
          });
          assert.deepEqual(results.map((r) => r.status).sort(), ['capacity', 'pending']);
          const winner = results[0].status === 'pending' ? 0 : 1;
          assert.equal((await grant(ids[2], address[winner])).status, 'pending');
          const [snapshot] = await consistentSnapshot(backend, (c, now) =>
            c.execute(
              'SELECT ip, MAX(expires_at) AS expiry FROM ip_access_leases WHERE expires_at>? GROUP BY ip',
              [now],
            ),
          );
          assert.equal(snapshot.length, 1);
          assert.deepEqual(snapshot[0].ip, address[winner]);
          const [[counts]] = await owner.execute(
            'SELECT COUNT(*) AS n FROM integration_outbox WHERE origin_trace_id=?',
            [trace],
          );
          assert.equal(counts.n, '2');
          await withRollback(async (c) => {
            await lockUsers(c, [ids[2]]);
            await renewLease(c, ids[2], address[winner], trace, 1);
          });
          const [[afterRollback]] = await owner.execute(
            'SELECT COUNT(*) AS n FROM integration_outbox WHERE origin_trace_id=?',
            [trace],
          );
          assert.equal(afterRollback.n, '2');
          const [[target]] = await owner.query(
            "SELECT desired_revision FROM integration_targets WHERE service='firewall'",
          );
          assert.equal(BigInt(target.desired_revision), BigInt(initial.desired_revision) + 2n);
          // Two observation-only requests remain distinct even at identical revision.
          await transaction(backend, (c) => enqueueReconciliation(c, 'firewall', false, trace));
          await transaction(backend, (c) => enqueueReconciliation(c, 'firewall', false, trace));
          const [observations] = await owner.execute(
            'SELECT id,revision FROM integration_outbox WHERE origin_trace_id=? ORDER BY id',
            [trace],
          );
          assert.equal(observations.length, 4);
          assert.equal(observations[2].revision, observations[3].revision);
          assert.notEqual(observations[2].id, observations[3].id);
        } finally {
          await owner.execute('DELETE FROM integration_outbox WHERE origin_trace_id=?', [trace]);
          for (const id of ids) await owner.execute('DELETE FROM users WHERE id=?', [id]);
          // Do not decrement authoritative revision; this lab cleanup is itself a change.
          await owner.query(
            "UPDATE integration_targets SET desired_revision=desired_revision+1 WHERE service='firewall'",
          );
          ids.length = 0;
        }
      },
    );
    await t.test(
      'historical Discord mappings survive nation deletion; intent nonce unique',
      async () => {
        await owner.beginTransaction();
        try {
          const u = await insertUser(owner, `G_${suffix}`);
          const [n] = await owner.execute(
            "INSERT INTO nations(identifier,leader_id,color,invite_only) VALUES (?,?,'gold',0)",
            [`g-${suffix}`, u],
          );
          await owner.execute(
            'INSERT INTO discord_nation_resources(nation_id,identifier) VALUES(?,?)',
            [n.insertId, `g-${suffix}`],
          );
          const nonce = randomUUID();
          await owner.execute(
            "INSERT INTO discord_resource_intents(nation_id,kind,nonce) VALUES(?,'role',?)",
            [n.insertId, nonce],
          );
          await assert.rejects(
            owner.execute(
              "INSERT INTO discord_resource_intents(nation_id,kind,nonce) VALUES(?,'role',?)",
              [n.insertId, nonce],
            ),
            constraint,
          );
          await owner.execute('DELETE FROM nations WHERE id=?', [n.insertId]);
          const [rows] = await owner.execute(
            'SELECT nation_id FROM discord_nation_resources WHERE nation_id=?',
            [n.insertId],
          );
          assert.equal(rows.length, 1);
        } finally {
          await owner.rollback();
        }
      },
    );
  } finally {
    for (const id of ids) await owner.execute('DELETE FROM users WHERE id=?', [id]);
    await Promise.all([worker.end(), backend.end(), owner.end()]);
  }
});
