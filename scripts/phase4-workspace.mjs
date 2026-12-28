import { readFileSync, writeFileSync } from 'node:fs';
const changes = new Map();
const read = (p) => changes.get(p) ?? readFileSync(p, 'utf8');
function insert(p, marker, replacement, already) {
  const text = read(p);
  if (text.includes(already)) return;
  const matches = [
    ...text.matchAll(
      new RegExp(marker.source, marker.flags.includes('g') ? marker.flags : marker.flags + 'g'),
    ),
  ];
  if (matches.length !== 1)
    throw new Error(`Expected exactly one integration anchor in ${p}; inspect local source.`);
  changes.set(p, text.replace(marker, replacement));
}
const contracts = 'packages/contracts/src/index.ts';
if (!/['"]\.\/domain\.js['"]/.test(read(contracts)))
  changes.set(contracts, read(contracts).trimEnd() + "\nexport * from './domain.js';\n");
const app = 'apps/backend/src/auth/app.ts';
insert(
  app,
  /createAuthBackend\(\s*options:\s*\{/,
  "$&\n  mount?: (app: import('express').Express) => void;",
  'mount?:',
);
insert(
  app,
  /const mapErrors:\s*ErrorRequestHandler\s*=/,
  'options.mount?.(app);\n  $&',
  'options.mount?.(app)',
);
const main = 'apps/backend/src/auth-main.ts';
insert(
  main,
  /import\s*\{\s*createAuthBackend\s*\}\s*from\s*['"]\.\/auth\/app\.js['"];?/,
  "$&\nimport { DomainService } from './domain/service.js';\nimport { mountDomainRoutes } from './domain/routes.js';",
  './domain/service.js',
);
insert(
  main,
  /createAuthBackend\(\s*\{/,
  '$&\n      mount: app => mountDomainRoutes(app, new DomainService(pool)),',
  'mount:',
);
const pkg = 'package.json';
const json = JSON.parse(read(pkg));
json.scripts['domain:test'] = 'bash scripts/phase4.sh test';
json.scripts['domain:smoke'] = 'bash scripts/phase4.sh smoke';
changes.set(pkg, JSON.stringify(json, null, 2) + '\n');
for (const [path, source] of changes) writeFileSync(path, source);
