import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
try {
  writeFileSync(
    new URL('../.env.phase6b', import.meta.url),
    `PHASE6B_RCON_PASSWORD=${randomBytes(32).toString('hex')}\n`,
    { flag: 'wx', mode: 0o600 },
  );
  console.log('Created independent private Minecraft lab credential.');
} catch (error) {
  if (error?.code !== 'EEXIST') throw error;
  console.log('Existing .env.phase6b left untouched.');
}
