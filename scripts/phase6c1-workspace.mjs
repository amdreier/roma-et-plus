import { readFileSync, writeFileSync } from 'node:fs';
const edits = new Map();
const read = (p) => edits.get(p) ?? readFileSync(p, 'utf8');
const append = (p, s) => {
  if (!read(p).includes(s.trim())) edits.set(p, read(p).trimEnd() + '\n' + s.trim() + '\n');
};
const palette = {
  black: '000000',
  dark_blue: '0000AA',
  dark_green: '00AA00',
  dark_aqua: '00AAAA',
  dark_red: 'AA0000',
  dark_purple: 'AA00AA',
  gold: 'FFAA00',
  gray: 'AAAAAA',
  dark_gray: '555555',
  blue: '5555FF',
  green: '55FF55',
  aqua: '55FFFF',
  red: 'FF5555',
  light_purple: 'FF55FF',
  yellow: 'FFFF55',
  white: 'FFFFFF',
};
const pkg = JSON.parse(read('package.json'));
Object.assign(pkg.scripts, {
  'dc:protocol': 'node --test tests/integration/discord.protocol.mjs',
  'dc:setup': 'bash scripts/phase6c1.sh setup',
  'dc:step': 'bash scripts/phase6c1.sh step',
  'dc:status': 'bash scripts/phase6c1.sh status',
  'dc:disable': 'bash scripts/phase6c1.sh disable',
  'dc:test': 'bash scripts/phase6c1.sh test',
  'dc:test-down': 'bash scripts/phase6c1.sh test-down',
  'dc:down': 'bash scripts/phase6c1.sh down',
});
edits.set('package.json', JSON.stringify(pkg, null, 2) + '\n');
if (!read('packages/integrations/src/index.ts').includes('./discord/rest.js'))
  append(
    'packages/integrations/src/index.ts',
    "export * from './discord/rest.js';\nexport { DiscordProvisioner, initialOverwrites, auditCandidate, verifyInitial, marker, reason } from './discord/provision.js';\nexport type { Intent, Kind } from './discord/provision.js';",
  );
const layout = 'apps/frontend/templates/web-layout.php';
if (!read(layout).includes('const WEB_COLOR_HEX')) {
  const re = /^function web_color_input\([^\n]*\): void\s*\{[\s\S]*?^\}/m;
  const src = read(layout);
  if (!re.test(src)) throw new Error('Color picker function not found');
  const map = Object.entries(palette)
    .map(([k, v]) => `'${k}'=>'${v}'`)
    .join(',');
  edits.set(
    layout,
    src.replace(
      re,
      () => `const WEB_COLOR_HEX = [${map}];
function web_color_input(string $selected='black'): void
{
    echo '<label class="field nation-color-picker">Display Color: <select name="color">';
    foreach (WEB_COLORS as $color) echo '<option value="'.web_e($color).'"'.($selected===$color?' selected':'').'>'.web_e(ucwords(str_replace('_',' ',$color)).' (#'.WEB_COLOR_HEX[$color].')').'</option>';
    echo '</select> <span class="nation-color-swatch" aria-hidden="true"></span></label>';
}`,
    ),
  );
}
if (!read('apps/frontend/public/assets/rep.css').includes('.nation-color-swatch'))
  append(
    'apps/frontend/public/assets/rep.css',
    `/* Native dropdown with live swatch; no inline styles or script. */\n.nation-color-swatch { display: inline-block; width: 1em; height: 1em; vertical-align: middle; border: 1px solid #333; background: #000; }\n${Object.entries(
      palette,
    )
      .map(
        ([k, v]) =>
          `.nation-color-picker:has(option[value="${k}"]:checked) .nation-color-swatch { background-color: #${v}; }`,
      )
      .join('\n')}`,
  );
for (const [p, s] of edits) writeFileSync(p, s);
