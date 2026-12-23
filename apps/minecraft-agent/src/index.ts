import { loadConfig, createHttpApp, finishHttpApp, listen, createLogger } from '@rep/common';

try {
  const config = loadConfig();
  const { app, log } = createHttpApp({ service: 'minecraft-agent', release: config.release });
  // No command, integration, DB, or privileged route exists in Phase 1.
  finishHttpApp(app, log);
  listen(app, config.port, log);
} catch {
  createLogger('minecraft-agent', 'unknown')('error', {
    action: 'startup',
    outcome: 'failure',
    errorCode: 'STARTUP_FAILED',
  });
  process.exitCode = 1;
}
