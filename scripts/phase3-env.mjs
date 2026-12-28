import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
try {
  const lines = ['PHASE3_FRONTEND_SECRET', 'PHASE3_PASSWORD_PEPPER'].map(
    (name) => `${name}=${randomBytes(32).toString('hex')}`,
  );
  writeFileSync(new URL('../.env.phase3', import.meta.url), lines.join('\n') + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log('Created local authentication secrets (.env.phase3, 0600).');
} catch (error) {
  if (error?.code !== 'EEXIST') throw error;
  console.log('Existing .env.phase3 left untouched.');
}
