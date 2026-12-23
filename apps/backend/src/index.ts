import { loadConfig, loadSecret, listen, createLogger, ConfigError } from '@rep/common';
import { createMockIntegrations } from '@rep/integrations';
import { createBackend } from './app.js';

try {
  const config = loadConfig();
  const frontendSecret = loadSecret('REP_FRONTEND_SECRET');
  const { app, log } = createBackend({
    release: config.release,
    frontendSecret,
    minecraft: createMockIntegrations().minecraft,
  });
  listen(app, config.port, log);
} catch (error) {
  createLogger('backend', 'unknown')('error', {
    action: 'startup',
    outcome: 'failure',
    errorCode: error instanceof ConfigError ? 'CONFIG_INVALID' : 'STARTUP_FAILED',
  });
  process.exitCode = 1;
}
