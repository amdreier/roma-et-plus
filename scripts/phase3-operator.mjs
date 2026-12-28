import { loadSecret } from '@rep/common';
import { loadDatabaseConfig, createDatabasePool } from '@rep/database';
import { AuthService, validUsername } from '../apps/backend/dist/auth/service.js';
try {
  const config = loadDatabaseConfig({
    ...process.env,
    REP_DB_USER: 'rep_backend',
    REP_DB_PASSWORD: process.env.PHASE2_BACKEND_PASSWORD,
  });
  const username = process.argv[2];
  if (
    process.env.REP_MODE !== 'test' ||
    config.database !== 'repphase2test' ||
    config.host !== 'mysql' ||
    config.port !== 3306 ||
    !username ||
    !validUsername(username) ||
    !username.startsWith('Lab_') ||
    process.argv.length !== 3
  )
    throw new Error('Expected disposable Lab_ username');
  const pool = createDatabasePool(config);
  try {
    const auth = await AuthService.create(
      pool,
      Buffer.from(loadSecret('REP_PASSWORD_PEPPER'), 'hex'),
    );
    const token = await auth.operatorSetup(username);
    // Explicit owner-only delivery; not a general application log. Do not put this token in a command argument or commit it.
    process.stdout.write(`One-time lab setup/reset token (15 minutes): ${token}\n`);
  } finally {
    await pool.end();
  }
} catch {
  console.error('Lab operator setup failed; inspect lab configuration.');
  process.exitCode = 1;
}
