import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const names = ['ROOT', 'OWNER', 'BACKEND', 'WORKER'];
try {
  writeFileSync(
    new URL('../.env.phase2', import.meta.url),
    names.map((n) => `PHASE2_${n}_PASSWORD=${randomBytes(32).toString('hex')}\n`).join(''),
    { flag: 'wx', mode: 0o600 },
  );
  console.log('Created isolated Phase 2 credentials (.env.phase2, 0600).');
} catch (error) {
  if (error?.code !== 'EEXIST') throw error;
  console.log('Existing .env.phase2 left untouched.');
}
