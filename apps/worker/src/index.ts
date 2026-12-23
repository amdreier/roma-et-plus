import { loadConfig, createHttpApp, finishHttpApp, listen, createLogger } from '@rep/common';
import { createMockIntegrations } from '@rep/integrations';

try {
  const config = loadConfig();
  const integrations = createMockIntegrations();
  // Validate mock adapter shape, no external I/O or scheduling yet.
  await integrations.minecraft.status();
  const { app, log } = createHttpApp({ service: 'worker', release: config.release });
  // No command, integration, DB, or privileged route exists in Phase 1.
  finishHttpApp(app, log);
  listen(app, config.port, log);
} catch {
  createLogger('worker', 'unknown')('error', {
    action: 'startup',
    outcome: 'failure',
    errorCode: 'STARTUP_FAILED',
  });
  process.exitCode = 1;
}
