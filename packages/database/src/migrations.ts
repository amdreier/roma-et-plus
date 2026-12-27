import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import { openDatabaseConnection } from './connection.js';
import type { DatabaseConfig } from './connection.js';
import { initialColumns, initialConstraints } from './schema.js';

const version = '001_initial';
const historyDDL = `CREATE TABLE schema_migrations (
  version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('started','completed') NOT NULL,
  started_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  applied_at DATETIME(6) NULL,
  schema_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  CONSTRAINT ck_migrations_state CHECK ((state='started' AND applied_at IS NULL AND schema_digest IS NULL) OR
    (state='completed' AND applied_at IS NOT NULL AND schema_digest IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs`;
const historyColumns = [
  'version',
  'checksum',
  'state',
  'started_at',
  'applied_at',
  'schema_digest',
];
const sha256 = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

export function migrationStatements(sql: string): string[] {
  const statements = sql.split(/^-- rep:statement\s*$/m).map((s) => s.trim());
  if (statements.some((s) => !s.endsWith(';') || s.length === 0))
    throw new Error('Invalid migration statement boundary');
  return statements;
}

async function inventory(connection: Connection): Promise<string[]> {
  const [rows] = await connection.query<
    RowDataPacket[]
  >(`SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine
    FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`);
  if (
    rows.some((r) => r.type !== 'BASE TABLE' || r.engine !== 'InnoDB' || typeof r.name !== 'string')
  ) {
    throw new Error('Unexpected schema objects or engine');
  }
  const [extras] = await connection.query<RowDataPacket[]>(`SELECT
    (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()) +
    (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE()) +
    (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=DATABASE()) AS n`);
  if (Number(extras[0]?.n) !== 0) throw new Error('Unexpected routines, triggers or events');
  return rows.map((r) => String(r.name)).sort();
}

async function verifyColumns(
  connection: Connection,
  table: string,
  expected: readonly string[],
): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
    [table],
  );
  if (JSON.stringify(rows.map((r) => r.name)) !== JSON.stringify(expected))
    throw new Error(`Unexpected columns: ${table}`);
}

async function verifyConstraints(
  connection: Connection,
  table: string,
  expected: readonly string[],
): Promise<void> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT CONSTRAINT_NAME AS name, ENFORCED AS enforced
    FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?`,
    [table],
  );
  if (
    rows.some((r) => r.enforced !== 'YES') ||
    JSON.stringify(rows.map((r) => String(r.name)).sort()) !== JSON.stringify([...expected].sort())
  )
    throw new Error(`Unexpected constraints: ${table}`);
}

async function verifyHistoryShape(connection: Connection): Promise<void> {
  await verifyColumns(connection, 'schema_migrations', historyColumns);
  await verifyConstraints(connection, 'schema_migrations', ['PRIMARY', 'ck_migrations_state']);
  const [rows] = await connection.query<
    RowDataPacket[]
  >(`SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_KEY AS colkey
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='schema_migrations' ORDER BY ORDINAL_POSITION`);
  const expected = [
    ['varchar(64)', 'NO', 'PRI'],
    ['char(64)', 'NO', ''],
    ["enum('started','completed')", 'NO', ''],
    ['datetime(6)', 'NO', ''],
    ['datetime(6)', 'YES', ''],
    ['char(64)', 'YES', ''],
  ];
  if (JSON.stringify(rows.map((r) => [r.type, r.nullable, r.colkey])) !== JSON.stringify(expected))
    throw new Error('Unexpected migration history shape');
}

async function schemaDigest(connection: Connection): Promise<string> {
  const names = await inventory(connection);
  const definitions: string[] = [];
  for (const name of names) {
    if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected table name');
    const [rows] = await connection.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${name}\``);
    const ddl: unknown = rows[0]?.['Create Table'];
    if (typeof ddl !== 'string') throw new Error('Cannot inspect schema');
    // Auto-increment counters change with normal writes; they are not schema drift.
    definitions.push(ddl.replace(/ AUTO_INCREMENT=\d+/g, ''));
  }
  return sha256(JSON.stringify(definitions));
}

async function verifyInitialSchema(connection: Connection): Promise<void> {
  const expected = [...Object.keys(initialColumns), 'schema_migrations'].sort();
  if (JSON.stringify(await inventory(connection)) !== JSON.stringify(expected))
    throw new Error('Unexpected initial table inventory');
  for (const [table, columns] of Object.entries(initialColumns))
    await verifyColumns(connection, table, columns);
  for (const [table, constraints] of Object.entries(initialConstraints))
    await verifyConstraints(connection, table, constraints);
  const [mutexes] = await connection.query<RowDataPacket[]>(
    'SELECT name FROM domain_mutex ORDER BY name',
  );
  if (
    JSON.stringify(mutexes.map((r) => r.name)) !== JSON.stringify(['lease_admission', 'membership'])
  )
    throw new Error('Missing or unexpected mutex seed');
  const [generations] = await connection.query<RowDataPacket[]>(
    'SELECT id, OCTET_LENGTH(generation) AS size FROM deployment_state',
  );
  if (
    generations.length !== 1 ||
    Number(generations[0]?.id) !== 1 ||
    Number(generations[0]?.size) !== 16
  )
    throw new Error('Invalid deployment generation');
  const [targets] = await connection.query<RowDataPacket[]>(
    'SELECT service FROM integration_targets ORDER BY CAST(service AS CHAR)',
  );
  if (
    JSON.stringify(targets.map((r) => r.service)) !==
    JSON.stringify(['discord', 'firewall', 'minecraft'])
  )
    throw new Error('Missing or unexpected integration targets');
}

export interface MigrationOptions {
  directory: string;
  lockSeconds?: number;
}

/** Phase 2 deliberately supports only the reviewed initial migration. Extend this runner with a
 * new manifest/verification step when a subsequent schema migration actually exists. */
export async function migrate(
  config: DatabaseConfig,
  options: MigrationOptions,
): Promise<'applied' | 'unchanged'> {
  const files = (await readdir(options.directory)).filter((f) => f.endsWith('.sql')).sort();
  if (JSON.stringify(files) !== JSON.stringify([`${version}.sql`]))
    throw new Error('Unexpected migration inventory; runner must be updated explicitly');
  const bytes = await readFile(join(options.directory, `${version}.sql`));
  const checksum = sha256(bytes);
  const statements = migrationStatements(bytes.toString('utf8'));
  const lockSeconds = options.lockSeconds ?? 30;
  if (!Number.isInteger(lockSeconds) || lockSeconds < 0 || lockSeconds > 60)
    throw new Error('Invalid migration lock timeout');
  const connection = await openDatabaseConnection(config);
  const lock = `rep_migrate:${config.database}`;
  let locked = false;
  try {
    const [locks] = await connection.execute<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS acquired', [
      lock,
      lockSeconds,
    ]);
    if (Number(locks[0]?.acquired) !== 1) throw new Error('Migration lock unavailable');
    locked = true;
    const names = await inventory(connection);
    if (!names.includes('schema_migrations')) {
      if (names.length !== 0) throw new Error('Refusing to bootstrap nonempty unknown schema');
      await connection.query(historyDDL);
    }
    await verifyHistoryShape(connection);
    const [history] = await connection.query<RowDataPacket[]>(
      'SELECT version, checksum, state, schema_digest FROM schema_migrations ORDER BY version',
    );
    if (history.length > 1 || (history.length === 1 && history[0]?.version !== version))
      throw new Error('Unexpected migration history');
    const previous = history[0];
    if (previous) {
      if (previous.checksum !== checksum) throw new Error('Migration checksum mismatch');
      if (previous.state !== 'completed')
        throw new Error('Incomplete migration; inspect before recovery');
      await verifyInitialSchema(connection);
      if (previous.schema_digest !== (await schemaDigest(connection)))
        throw new Error('Schema drift detected');
      return 'unchanged';
    }
    if (JSON.stringify(await inventory(connection)) !== JSON.stringify(['schema_migrations']))
      throw new Error('Unexpected objects before initial migration');
    // Autocommit is deliberate: DDL is not transactionally reversible.
    await connection.execute(
      "INSERT INTO schema_migrations (version, checksum, state) VALUES (?, ?, 'started')",
      [version, checksum],
    );
    for (const statement of statements) await connection.query(statement);
    await verifyInitialSchema(connection);
    const digest = await schemaDigest(connection);
    await connection.execute(
      "UPDATE schema_migrations SET state='completed', applied_at=UTC_TIMESTAMP(6), schema_digest=? WHERE version=? AND state='started'",
      [digest, version],
    );
    return 'applied';
  } finally {
    // Same physical session holds the lock and executes every DDL statement. No reconnect.
    // Cleanup failures must not mask the primary error; disconnect releases the lock.
    if (locked) {
      try {
        await connection.execute('SELECT RELEASE_LOCK(?)', [lock]);
      } catch {
        /* disconnect below */
      }
    }
    try {
      await connection.end();
    } catch {
      connection.destroy();
    }
  }
}
