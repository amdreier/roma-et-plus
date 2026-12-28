import { readFileSync, writeFileSync } from 'node:fs';
const update = (path, fn) => {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  fn(value);
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
};
const database = JSON.parse(readFileSync('packages/database/package.json', 'utf8'));
const contracts = JSON.parse(readFileSync('packages/contracts/package.json', 'utf8'));
update('apps/backend/package.json', (p) => {
  p.dependencies['@rep/database'] = database.version;
  p.dependencies.mysql2 = database.dependencies.mysql2;
  p.dependencies.zod = contracts.dependencies.zod;
});
update('apps/backend/tsconfig.json', (p) => {
  if (!p.references.some((r) => r.path === '../../packages/database'))
    p.references.push({ path: '../../packages/database' });
});
update('package.json', (p) => {
  Object.assign(p.scripts, {
    'auth:setup': 'bash scripts/phase3.sh setup',
    'auth:test': 'bash scripts/phase3.sh test',
    'auth:smoke': 'bash scripts/phase3.sh smoke',
    'auth:down': 'bash scripts/phase3.sh down',
  });
});

const contractIndex = 'packages/contracts/src/index.ts';
const contractSource = readFileSync(contractIndex, 'utf8');
if (!contractSource.includes("'./auth.js'") && !contractSource.includes('"./auth.js"'))
  writeFileSync(contractIndex, contractSource.trimEnd() + "\nexport * from './auth.js';\n");
