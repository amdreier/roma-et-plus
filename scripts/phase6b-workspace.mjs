import { readFileSync, writeFileSync } from 'node:fs';
const edits = new Map();
const read = (p) => edits.get(p) ?? readFileSync(p, 'utf8');
function replace(p, pattern, replacement, present) {
  const s = read(p);
  if (s.includes(present) || s.replace(/\s/g, '').includes(present.replace(/\s/g, ''))) return;
  const matches = [
    ...s.matchAll(
      new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'),
    ),
  ];
  if (matches.length !== 1) throw new Error(`Expected one anchor in ${p}: ${pattern.source}`);
  edits.set(p, s.replace(pattern, replacement));
}
const pkg = JSON.parse(read('package.json'));
for (const cmd of ['setup', 'probe', 'mode', 'status', 'down', 'canary'])
  pkg.scripts[`mc:${cmd}`] = `bash scripts/phase6b.sh ${cmd}`;
delete pkg.scripts['mc:names'];
pkg.scripts['web:names'] = 'bash scripts/phase6b.sh names';
pkg.scripts['mc:protocol'] = 'node --test tests/integration/rcon.protocol.mjs';
edits.set('package.json', JSON.stringify(pkg, null, 2) + '\n');
const exports = 'packages/integrations/src/index.ts';
if (!read(exports).includes('./minecraft/rcon.js'))
  edits.set(
    exports,
    read(exports).trimEnd() +
      "\nexport * from './minecraft/rcon.js';\nexport * from './minecraft/vanilla.js';\n",
  );
const main = 'apps/backend/src/auth-main.ts';
replace(
  main,
  /import\s*\{\s*createMockIntegrations\s*\}\s*from\s*['"]@rep\/integrations['"];?/,
  "import { labMinecraft } from './minecraft-lab.js';",
  'import { labMinecraft }',
);
replace(
  main,
  /const auth\s*=\s*await AuthService\.create\(\s*pool,\s*pepper\s*,?\s*\);/,
  `const mc = labMinecraft(pool);
    const auth = await AuthService.create(pool,pepper,mc.recovery);`,
  'const mc = labMinecraft(pool)',
);
replace(
  main,
  /new DomainService\(\s*pool\s*\)/,
  'new DomainService(pool,mc.link)',
  'new DomainService(pool,mc.link)',
);
replace(
  main,
  /minecraft:\s*createMockIntegrations\(\)\.minecraft/,
  'minecraft: mc.status',
  'minecraft: mc.status',
);
const service = 'apps/backend/src/domain/service.ts';
if (!read(service).includes("from './nation-name.js'"))
  edits.set(
    service,
    "import { ensureUniqueDisplayName } from './nation-name.js';\n" + read(service),
  );
replace(
  service,
  /async list\(\s*page:\s*number,\s*limit:\s*number\s*,?\s*\)/,
  'async list(page:number,limit:number,raw?:string)',
  'async list(page:number,limit:number,raw?:string)',
);
// Make this idempotent even after Prettier by using independent durable markers.
replace(
  service,
  /const \[rows\]\s*=\s*await c\.query<Nation\[\]>\(\s*['"]SELECT id,identifier,display_name,color,invite_only,leader_id FROM nations ORDER BY id LIMIT \? OFFSET \?['"],\s*\[\s*limit\s*\+\s*1,\s*\(page\s*-\s*1\)\s*\*\s*limit\s*\]\s*,?\s*\);/,
  `const digest=tokenDigest(raw);
      const observed=digest?await session(c,digest):undefined;
      const viewer=observed?await user(c,observed.user_id):undefined;
      const ownNation=viewer&&observed&&viewer.auth_version===observed.auth_version?viewer.nation_id:null;
      const [rows]=await c.query<Nation[]>('SELECT id,identifier,display_name,color,invite_only,leader_id FROM nations ORDER BY (id <=> ?) DESC,id LIMIT ? OFFSET ?',[ownNation,limit+1,(page-1)*limit]);`,
  'ORDER BY (id <=> ?) DESC',
);
replace(
  service,
  /unaffiliated\(a\);\s*const \[r\]\s*=\s*await c\.execute<ResultSetHeader>\(/,
  `unaffiliated(a);
      await ensureUniqueDisplayName(c,v.displayName??v.identifier);
      const [r]=await c.execute<ResultSetHeader>(`,
  'v.displayName ?? v.identifier);',
);
replace(
  service,
  /let changed\s*=\s*display\s*!==\s*n\.display_name\s*\|\|\s*color\s*!==\s*n\.color;/,
  `if(display!==n.display_name) await ensureUniqueDisplayName(c,display??n.identifier,id);
      let changed=display!==n.display_name||color!==n.color;`,
  'ensureUniqueDisplayName(c, display ?? n.identifier',
);
const routes = 'apps/backend/src/domain/routes.ts';
replace(
  routes,
  /domain\.list\(\s*page,\s*limit\s*\)/,
  'domain.list(page,limit,session(req))',
  'domain.list(page, limit, session(req))',
);
const layout = 'apps/frontend/templates/web-layout.php';
replace(
  layout,
  /web_input\('password','Password:','password','','current-password'\);\s*web_submit\('Login'\);/,
  `web_input('password','Password:','password','','current-password'); echo '<p class="forgot-password"><a href="/recovery">Forgot password?</a></p>'; web_submit('Login');`,
  'class="forgot-password"',
);
replace(
  layout,
  /echo ' <a href="\/recovery">Forgot password\?<\/a><\/div>';\s*web_end\(\);/,
  "echo '</div>'; web_end();",
  "echo '</div>'; web_end();",
);
replace(
  layout,
  /Be online to receive the private link\. Actual delivery is disabled in this development phase\./,
  'Be online to receive the private link. Delivery requires a managed Minecraft integration.',
  'Delivery requires a managed Minecraft integration.',
);
const security = 'apps/frontend/src/web-security.php';
replace(
  security,
  /'USERNAME_EXISTS'\s*=>\s*'That username is unavailable\.',/,
  "$&\n        'NATION_NAME_EXISTS' => 'That nation display name is already in use.',",
  "'NATION_NAME_EXISTS'",
);
const tests = 'tests/integration/domain.integration.mjs';
replace(
  tests,
  /assert\.equal\(\(await call\('\/nations','POST',spec\('a'\),c\)\)\.status,409\);|assert\.equal\(\s*\(await call\('\/nations',\s*'POST',\s*spec\('a'\),\s*c\)\)\.status,\s*409\s*,?\s*\);/,
  `$&
    const duplicate=await call('/nations','POST',{...spec('duplicate'),displayName:' '+spec('a').identifier.toUpperCase()+' '},c);
    assert.equal(duplicate.status,409);assert.equal(duplicate.body.error.code,'NATION_NAME_EXISTS');
    assert.equal((await call(\`/nations/\${m}\`,'PATCH',{displayName:spec('a').identifier},b)).body.error.code,'NATION_NAME_EXISTS');
    const ownFirst=await call('/nations?limit=1','GET',undefined,b);
    assert.equal(ownFirst.body.data[0].id,m);assert.equal(ownFirst.body.meta.hasMore,true);
    const nameRace=await Promise.all([call('/nations','POST',{...spec('racec'),displayName:prefix+' É'},c),call('/nations','POST',{...spec('raced'),displayName:prefix+' e\u0301'},d)]);
    assert.deepEqual(nameRace.map(r=>r.status).sort(),[201,409]);
    const nameWinner=nameRace[0].status===201?c:d;
    const nameNation=nameRace.find(r=>r.status===201).body.data.id;
    assert.equal((await call(\`/nations/\${nameNation}\`,'DELETE',undefined,nameWinner)).status,204);`,
  'const duplicate = await call',
);
// Prefix test display names to avoid collisions with manual lab records.
replace(
  tests,
  /displayName:\s*'Nation A'/,
  "displayName: prefix + ' Nation A'",
  "prefix + ' Nation A'",
);
const browser = 'tests/browser/frontend.browser.mjs';
replace(
  browser,
  /const loginCsrf\s*=\s*await token\(guest,\s*['"]login['"]\);/,
  `const forgotBeforeLogin=await guest.locator('form[data-action="login"]').evaluate(form=>{
      const forgot=form.querySelector('a[href="/recovery"]'), submit=form.querySelector('button[type="submit"]');
      return !!forgot && !!submit && Boolean(forgot.compareDocumentPosition(submit)&4);
    });
    assert.equal(forgotBeforeLogin,true);
    $&`,
  'const forgotBeforeLogin',
);
for (const [p, s] of edits) writeFileSync(p, s);
