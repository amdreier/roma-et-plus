import { loadConfig, loadSecret, listen, createLogger } from '@rep/common';
import { createDatabasePool, loadDatabaseConfig, checkout } from '@rep/database';
import { labMinecraft } from './minecraft-lab.js';
import { AuthService } from './auth/service.js';
import { createAuthBackend } from './auth/app.js';
import { DomainService } from './domain/service.js';
import { mountDomainRoutes } from './domain/routes.js';

// Temporary lab entrypoint. The ordinary Phase 1 stack remains intact until frontend integration.
try {
  const config = loadConfig();
  const db = loadDatabaseConfig();
  if (
    config.mode !== 'test' ||
    db.host !== 'mysql' ||
    db.port !== 3306 ||
    db.database !== 'repphase2test' ||
    db.user !== 'rep_backend'
  )
    throw new Error('Refusing non-lab database');
  const frontendSecret = loadSecret('REP_FRONTEND_SECRET');
  const pepper = Buffer.from(loadSecret('REP_PASSWORD_PEPPER'), 'hex');
  const pool = createDatabasePool(db);
  try {
    const connection = await checkout(pool);
    try {
      await connection.query('SELECT id FROM users LIMIT 1');
    } finally {
      connection.release();
    }
    const mc = labMinecraft(pool);
    const auth = await AuthService.create(pool, pepper, mc.recovery);
    const { app, log } = createAuthBackend({
      mount: (app) => mountDomainRoutes(app, new DomainService(pool, mc.link)),
      release: config.release,
      frontendSecret,
      auth,
      minecraft: mc.status,
    });
    const server = listen(app, config.port, log);
    server.once('close', () => {
      void pool.end().catch(() => {
        process.exitCode = 1;
      });
    });
    server.once('error', () => {
      void pool.end().catch(() => {
        process.exitCode = 1;
      });
    });
  } catch (error) {
    await pool.end();
    throw error;
  }
} catch {
  createLogger('backend', 'unknown')('error', {
    action: 'startup',
    outcome: 'failure',
    errorCode: 'AUTH_STARTUP_FAILED',
  });
  process.exitCode = 1;
}
