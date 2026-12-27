import {
  loadDatabaseConfig,
  migrate,
  databaseErrorCode,
  openDatabaseConnection,
} from '@rep/database';
try {
  const config = loadDatabaseConfig();
  if (
    config.database !== 'repphase2test' ||
    config.host !== 'mysql' ||
    config.user !== 'rep_owner' ||
    process.env.REP_MODE !== 'test'
  )
    throw new Error('Refusing non-lab database');
  if (process.argv[2] === 'status') {
    const c = await openDatabaseConnection(config);
    try {
      const [rows] = await c.query('SELECT version,state,applied_at FROM schema_migrations');
      console.log(JSON.stringify(rows));
    } finally {
      await c.end();
    }
  } else if (process.argv.length === 2) {
    console.log(
      `Migration 001: ${await migrate(config, { directory: '/app/database/migrations' })}`,
    );
  } else throw new Error('Unknown command');
} catch (error) {
  // Driver errors may contain SQL text or data. Never print them raw.
  const code = databaseErrorCode(error);
  console.error(
    code === 'DATABASE_ERROR' && error instanceof Error && !('sql' in error) && !('code' in error)
      ? error.message
      : code,
  );
  process.exitCode = 1;
}
