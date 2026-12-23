import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const hex = () => randomBytes(32).toString('hex');
const env = `REP_FRONTEND_SECRET=${hex()}
MYSQL_PASSWORD=${hex()}
MYSQL_ROOT_PASSWORD=${hex()}
`;
try {
  writeFileSync(new URL('../.env', import.meta.url), env, { flag: 'wx', mode: 0o600 });
  console.log('Created local-only .env (0600).');
} catch (error) {
  if (error?.code === 'EEXIST') console.log('Existing .env left untouched.');
  else throw error;
}
