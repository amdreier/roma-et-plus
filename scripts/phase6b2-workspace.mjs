import { readFileSync, writeFileSync } from 'node:fs';
const edits = new Map();
const read = (p) => edits.get(p) ?? readFileSync(p, 'utf8');
function replace(p, pattern, replacement, present) {
  const source = read(p);
  if (source.includes(present) || source.replace(/\s/g, '').includes(present.replace(/\s/g, '')))
    return;
  const matches = [
    ...source.matchAll(
      new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'),
    ),
  ];
  if (matches.length !== 1) throw new Error(`Expected one anchor in ${p}: ${pattern.source}`);
  edits.set(p, source.replace(pattern, replacement));
}
const pkg = JSON.parse(read('package.json'));
pkg.scripts['mc:scoreboard'] = 'bash scripts/phase6b2.sh inspect';
pkg.scripts['mc:scoreboard-probe'] = 'bash scripts/phase6b2.sh probe';
pkg.scripts['mc:teams-plan'] = 'bash scripts/phase6b2.sh plan';
pkg.scripts['mc:teams'] = 'bash scripts/phase6b2.sh apply';
pkg.scripts['mc:team-tests'] = 'node --test tests/integration/minecraft-teams.mjs';
edits.set('package.json', JSON.stringify(pkg, null, 2) + '\n');
const router = 'apps/frontend/public/web.php';
replace(
  router,
  /\$welcomeColor=null;\s*if \(in_array\(\$path,\['\/','\/romaetplus_home','\/guide'\],true\) && isset\(\$me\['nationId'\]\)\) \{\s*try \{ \$welcomeColor=web_data\(\$config,\$trace,\$session,'\/nations\/'\.\(int\)\$me\['nationId'\]\)\['color'\]\?\?null; \} catch \(RepWebError\) \{ \/\* Cosmetic only\. \*\/ \}\s*\}/,
  `$welcomeColor=null; $ownNation=null; $pendingJoinCount=0;
    if (isset($me['nationId'])) {
        try {
            $ownNation=web_data($config,$trace,$session,'/nations/'.(int)$me['nationId']);
            $welcomeColor=$ownNation['color']??null;
            if (($ownNation['id']??null)===$me['nationId'] && ($ownNation['leaderId']??null)===$me['id'] && is_array($ownNation['requests']??null)) {
                $pendingJoinCount=count($ownNation['requests']);
            }
        } catch (RepWebError) { /* Cosmetic only; never guess the count. */ }
    }`,
  '$pendingJoinCount=0;',
);
const layout = 'apps/frontend/templates/web-layout.php';
replace(
  layout,
  /global \$me, \$session;/,
  'global $me, $session, $pendingJoinCount;',
  'global $me, $session, $pendingJoinCount;',
);
replace(
  layout,
  /<a href="\/nation_manager">Nation Manager<\/a>/,
  `<a href="/nation_manager">Nation Manager'.(($pendingJoinCount??0)>0?' ('.(int)$pendingJoinCount.')':'').'</a>`,
  '($pendingJoinCount??0)>0',
);
replace(
  layout,
  /global \$me;\s*\$id=\(int\)\$nation\['id'\]/,
  "global $me, $pendingJoinCount;\n    $id=(int)$nation['id']",
  'global $me, $pendingJoinCount;',
);
replace(
  layout,
  /View nation \/ manage<\/a>/,
  `View nation / manage'.($leader&&($pendingJoinCount??0)>0?' ('.(int)$pendingJoinCount.')':'').'</a>`,
  '$leader&&($pendingJoinCount??0)>0',
);
replace(
  layout,
  /elseif \(!\$pending\) web_button\('apply:'\.\$id,'Send Join Request'\);/,
  `elseif (!$pending) { echo '<p>Sending a new join request cancels any existing request to another nation.</p>'; web_button('apply:'.$id,'Send Join Request'); }`,
  'cancels any existing request to another nation',
);
replace(
  layout,
  /global \$me;\s*web_start\('Nation Manager'\);/,
  "global $me, $welcomeColor;\n    web_start('Nation Manager');",
  "global $me, $welcomeColor;\n    web_start('Nation Manager')",
);
replace(
  layout,
  /Welcome to the REP Nation Manager, <b>/,
  `Welcome to the REP Nation Manager, <b class="'.web_e(web_color($welcomeColor??null)).'">`,
  'Welcome to the REP Nation Manager, <b class=',
);
const vanilla = 'packages/integrations/src/minecraft/vanilla.ts';
replace(
  vanilla,
  /click_event:\s*\{\s*action:\s*['"]open_url['"],\s*url:/,
  "color:'blue',italic:true,underlined:true,click_event:{action:'open_url',url:",
  'underlined:true,click_event',
);
const protocol = 'tests/integration/rcon.protocol.mjs';
replace(
  protocol,
  /assert\.equal\(\s*JSON\.parse\(\s*command\.slice\(\s*command\.indexOf\(\s*['\"]\{['\"]\s*\)\s*\)\s*\)\s*\.click_event\.url\s*,\s*`https:\/\/localhost:8443\/reset_pswd#\$\{token\}`\s*,?\s*\);/,
  `$&\n  const component=JSON.parse(command.slice(command.indexOf('{')));assert.equal(component.color,'blue');assert.equal(component.italic,true);assert.equal(component.underlined,true);`,
  'const component=JSON.parse',
);
const browser = 'tests/browser/frontend.browser.mjs';
replace(
  browser,
  /const applyToken\s*=\s*await token\(\s*b\s*,\s*`apply:\$\{id\}`\s*,?\s*\);/,
  `await visible(b.getByText('Sending a new join request cancels any existing request to another nation.',{exact:true}));\n    $&`,
  'Sending a new join request cancels any existing request',
);
replace(
  browser,
  /await a\.goto\(\s*detail\s*\);\s*await visible\(\s*a\.getByRole\(\s*'heading'\s*,\s*\{\s*name:\s*'Join Requests:'\s*,?\s*\}\s*,?\s*\)\s*,?\s*\);/,
  `await a.goto(origin+'/nation_manager');\n    await visible(a.getByRole('link',{name:'Nation Manager (1)',exact:true}));\n    await visible(a.locator('a[href="/nation_view?id='+id+'"]').filter({hasText:'View nation / manage (1)'}));\n    assert.equal(await a.locator('p b.color-dark_red').filter({hasText:usernames[0]}).count(),1);\n    await b.goto(origin+'/nation_manager');assert.equal(await b.getByRole('link',{name:'Nation Manager (1)',exact:true}).count(),0);\n    $&`,
  'Nation Manager (1)',
);
replace(
  browser,
  /const bId\s*=\s*acceptAction\.split\(':'\)\[2\];/,
  `// Pending count cleared after acceptance.\n    await a.goto(origin+'/nation_manager');\n    assert.equal(await a.getByRole('link',{name:'Nation Manager (1)',exact:true}).count(),0);\n    await visible(a.getByRole('link',{name:'Nation Manager',exact:true}));\n    $&`,
  '// Pending count cleared after acceptance.',
);
// Extend the existing protocol workflow instead of adding another redundant CI job.
const ci = '.github/workflows/minecraft-protocol.yml';
if (!read(ci).includes('npm run mc:team-tests'))
  edits.set(ci, read(ci).trimEnd() + '\n      - run: npm run mc:team-tests\n');
const frontendCi = '.github/workflows/frontend.yml';
replace(
  frontendCi,
  /      - run: php tests\/unit\/php-web\.php/,
  `$&\n      - run: php tests/unit/php-nation-notices.php`,
  'php tests/unit/php-nation-notices.php',
);
for (const [p, s] of edits) writeFileSync(p, s);
