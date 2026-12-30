import { readFileSync, writeFileSync } from 'node:fs';
const edits = new Map();
const read = (p) => edits.get(p) ?? readFileSync(p, 'utf8');
function replace(p, pattern, replacement, present) {
  const text = read(p);
  if (text.includes(present)) return;
  if (
    [
      ...text.matchAll(
        new RegExp(
          pattern.source,
          pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g',
        ),
      ),
    ].length !== 1
  )
    throw new Error(`Expected one anchor in ${p}`);
  edits.set(p, text.replace(pattern, replacement));
}
const root = 'package.json',
  worker = 'apps/worker/package.json',
  ts = 'apps/worker/tsconfig.json';
const pkg = JSON.parse(read(root));
for (const command of ['setup', 'test', 'down'])
  pkg.scripts[`reconcile:${command}`] = `bash scripts/phase6a.sh ${command}`;
edits.set(root, JSON.stringify(pkg, null, 2) + '\n');
const w = JSON.parse(read(worker));
w.dependencies['@rep/database'] = JSON.parse(read('packages/database/package.json')).version;
w.dependencies.mysql2 = JSON.parse(read('packages/database/package.json')).dependencies.mysql2;
edits.set(worker, JSON.stringify(w, null, 2) + '\n');
const conf = JSON.parse(read(ts));
if (!conf.references.some((r) => r.path === '../../packages/database'))
  conf.references.push({ path: '../../packages/database' });
edits.set(ts, JSON.stringify(conf, null, 2) + '\n');
// Only GET, only the exact known tracking parameter. Preserve raw functional
// parameters for the existing strict route allowlist. Never strip token fields.
const edge = 'scripts/phase5-edge.mjs';
replace(
  edge,
  /const safe\s*=/,
  `const stripChatGptTracking = (url) => {
  const index = url.indexOf('?');
  if (index === -1) return url;
  const parts = url.slice(index + 1).split('&');
  const marker = 'utm_source=chatgpt.com';
  if (parts.filter(part => part === marker).length !== 1) return url;
  const remaining = parts.filter(part => part !== marker);
  return url.slice(0, index) + (remaining.length ? '?' + remaining.join('&') : '');
};
const safe =`,
  'const stripChatGptTracking',
);
replace(
  edge,
  /if\s*\(\s*!safe\.test\(req\.url\s*\?\?\s*''\)/,
  `if (req.method === 'GET' && typeof req.url === 'string' && !/[\\r\\n]/.test(req.url)) req.url = stripChatGptTracking(req.url);
  if (!safe.test(req.url ?? '')`,
  'req.url = stripChatGptTracking',
);
const router = 'apps/frontend/public/web.php';
replace(
  router,
  /\$method=\$_SERVER\['REQUEST_METHOD'\]\?\?'GET';/,
  `$&
// Ignore only the known attribution parameter on reads, never a token or POST query.
if ($method==='GET' && ($_GET['utm_source']??null)==='chatgpt.com') unset($_GET['utm_source']);`,
  "unset($_GET['utm_source'])",
);
const layout = 'apps/frontend/templates/web-layout.php';
replace(
  layout,
  /echo '<p>Don’t have an account\? <a href="\/signup">Create an Account<\/a> or<\/p>';\s*web_button\('guest','Continue As Guest'\);\s*echo '<p><a href="\/recovery">Forgot password\?<\/a><\/p>';/,
  `echo '<div class="login-links">Don’t have an account? <a href="/signup">Create an Account</a> or '; web_button('guest','Continue As Guest');
    echo ' <a href="/recovery">Forgot password?</a></div>';`,
  'class="login-links"',
);
replace(
  layout,
  /Set a new password using your private one-time setup or recovery link\./,
  'Set a new password for the website account for which this private one-time setup or recovery link was issued. The token identifies the account, regardless of which account is currently signed in. If you did not request this link or receive it from the owner for your account, do not use it.',
  'The token identifies the account',
);
const guide = 'apps/frontend/templates/web-guide.php';
replace(
  guide,
  /<p>\/verify links your Discord account\.[\s\S]*?\/status reports Minecraft status\.<\/p>/,
  `<p><code>/verify</code> links your Discord account.</p>
<p><code>/reset-password</code> privately issues a reset link for your linked website account.</p>
<p><code>/whitelist</code> allows authorized members to whitelist a Minecraft account, optionally adding the Whitelisted role to a selected Discord member.</p>
<p><code>/help</code> describes whitelist usage.</p>
<p><code>/status</code> reports Minecraft status.</p>`,
  '<code>/verify</code>',
);
const css = 'apps/frontend/public/assets/rep.css';
if (!read(css).includes('.login-links'))
  edits.set(
    css,
    read(css).trimEnd() +
      '\n.login-links { margin: 1rem 0; }\n.login-links form { display: inline-block; margin-left: 0; }\n',
  );
const browser = 'tests/browser/frontend.browser.mjs';
replace(
  browser,
  /const loginCsrf\s*=\s*await token\(guest,\s*['"]login['"]\);/,
  `await guest.goto(origin+'/login?utm_source=chatgpt.com');
    await visible(guest.getByRole('heading',{name:'Login',exact:true}));
    assert.equal((await guest.request.get(origin+'/login?utm_source=chatgpt.com&unknown=1')).status(),404);
    assert.equal((await guest.request.get(origin+'/reset_pswd?token=synthetic&utm_source=chatgpt.com')).status(),404);
    assert.equal((await guest.request.get(origin+'/login?utm_source=chatgpt.com&utm_source=chatgpt.com')).status(),404);
    $&`,
  "'/login?utm_source=chatgpt.com'",
);
for (const [p, source] of edits) writeFileSync(p, source);
