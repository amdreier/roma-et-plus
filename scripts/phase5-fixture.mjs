// Explicit lab owner test fixture, not an application endpoint. No production access.
import { randomBytes, createHash } from 'node:crypto';
import { loadDatabaseConfig, openDatabaseConnection } from '@rep/database';
const [suffix, op, which, ...traces] = process.argv.slice(2);
const cfg = loadDatabaseConfig();
if (
  process.env.REP_MODE !== 'test' ||
  cfg.host !== 'mysql' ||
  cfg.port !== 3306 ||
  cfg.database !== 'repphase2test' ||
  cfg.user !== 'rep_owner' ||
  !/^[0-9a-f]{12}$/.test(suffix ?? '')
)
  throw new Error('Refusing non-lab fixture');
const usernames = ['a', 'b'].map((x) => `Lab_web_${suffix}${x}`);
const identifier = `web_${suffix}`;
const c = await openDatabaseConnection(cfg);
try {
  const [[modes]] = await c.query(
    "SELECT COUNT(*) AS n FROM integration_targets WHERE mode<>'disabled'",
  );
  if (Number(modes.n) !== 0) throw new Error('Test requires disabled integrations');
  const [users] = await c.execute(
    'SELECT id,username,auth_version,identity_revision FROM users WHERE username IN (?,?)',
    usernames,
  );
  if (op === 'cleanup') {
    if (which !== 'all' || traces.length > 200 || traces.some((x) => !/^[0-9a-f]{32}$/.test(x)))
      throw new Error('Invalid cleanup scope');
    await c.beginTransaction();
    try {
      const [resources] = await c.execute(
        'SELECT nation_id FROM discord_nation_resources WHERE identifier=?',
        [identifier],
      );
      for (const { nation_id: id } of resources) {
        const [members] = await c.execute('SELECT id FROM users WHERE nation_id=?', [id]);
        if (members.some((m) => !users.some((u) => u.id === m.id)))
          throw new Error('Unexpected member; refusing cleanup');
        await c.execute('UPDATE states SET leader_id=NULL WHERE nation_id=?', [id]);
        await c.execute('UPDATE users SET state_id=NULL,nation_id=NULL WHERE nation_id=?', [id]);
        await c.execute('DELETE FROM states WHERE nation_id=?', [id]);
        await c.execute('DELETE FROM nation_join_requests WHERE nation_id=?', [id]);
        await c.execute('DELETE FROM nations WHERE id=?', [id]);
        await c.execute('DELETE FROM discord_resource_intents WHERE nation_id=?', [id]);
        await c.execute('DELETE FROM discord_nation_resources WHERE nation_id=?', [id]);
      }
      for (const user of users) await c.execute('DELETE FROM users WHERE id=?', [user.id]);
      for (const trace of traces)
        await c.execute(
          "DELETE FROM integration_outbox WHERE origin_trace_id=UNHEX(?) AND kind='reconcile'",
          [trace],
        );
      await c.commit();
    } catch (error) {
      await c.rollback();
      throw error;
    }
  } else if (op === 'leases') {
    const [[row]] = await c.execute(
      'SELECT COUNT(*) AS n FROM ip_access_leases l JOIN users u ON u.id=l.user_id WHERE u.username IN (?,?)',
      usernames,
    );
    if (Number(row.n) !== 0) throw new Error('Unexpected lease in loopback lab');
    console.log('No test leases: PASS');
  } else {
    if (!['a', 'b'].includes(which) || traces.length !== 0)
      throw new Error('Invalid fixture target');
    const user = users.find((u) => u.username === `Lab_web_${suffix}${which}`);
    if (!user) throw new Error('Missing synthetic user');
    const raw = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(raw, 'ascii').digest();
    if (op === 'reset') {
      await c.execute('DELETE FROM password_reset_tokens WHERE user_id=?', [user.id]);
      await c.execute(
        "INSERT INTO password_reset_tokens(user_id,token_hash,source,auth_version,identity_revision,expires_at) VALUES (?,?,'operator',?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE))",
        [user.id, digest, user.auth_version, user.identity_revision],
      );
    } else if (op === 'mc') {
      await c.execute('DELETE FROM minecraft_verification_tokens WHERE user_id=?', [user.id]);
      await c.execute(
        'INSERT INTO minecraft_verification_tokens(user_id,token_hash,expected_uuid,expected_username,auth_version,identity_revision,expires_at) VALUES (?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE))',
        [
          user.id,
          digest,
          randomBytes(16),
          `Lab${suffix}`,
          user.auth_version,
          user.identity_revision,
        ],
      );
    } else throw new Error('Unsupported fixture');
    // Captured by test process, never printed into CI output or passed as argv.
    process.stdout.write(raw + '\n');
  }
} finally {
  await c.end();
}
