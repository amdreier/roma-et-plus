import { readFileSync, writeFileSync } from 'node:fs';
const path = 'package.json';
const pkg = JSON.parse(readFileSync(path, 'utf8'));
// Browser automation is a development dependency only; runtime image prunes it.
pkg.devDependencies.playwright = '1.66.1';
for (const name of ['setup', 'test', 'status', 'down'])
  pkg.scripts[`web:${name}`] = `bash scripts/phase5.sh ${name}`;
writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
