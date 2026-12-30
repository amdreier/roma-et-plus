import { loadDatabaseConfig, openDatabaseConnection } from '@rep/database';
import { displayNameKey } from '../apps/backend/dist/domain/nation-name.js';
const db = loadDatabaseConfig();
if (
  process.env.REP_NAME_AUDIT !== '1' ||
  process.env.REP_MODE !== 'test' ||
  db.host !== 'mysql' ||
  db.port !== 3306 ||
  db.database !== 'repphase2test' ||
  db.user !== 'rep_owner'
)
  throw new Error('Refusing non-lab database');
const c = await openDatabaseConnection(db);
try {
  const [rows] = await c.query('SELECT id,identifier,display_name FROM nations ORDER BY id');
  const names = new Map();
  for (const row of rows) {
    const key = displayNameKey(row.display_name ?? row.identifier);
    const ids = names.get(key) ?? [];
    ids.push(row.id);
    names.set(key, ids);
  }
  const conflicts = [...names.values()].filter((ids) => ids.length > 1);
  for (const ids of conflicts) console.log('Conflicting nation IDs:', ids.join(','));
  if (conflicts.length) process.exitCode = 1;
  else console.log('No duplicate effective display names.');
} finally {
  await c.end();
}
