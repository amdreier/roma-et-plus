import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
const origin = 'https://localhost:8443';
const suffix = randomBytes(6).toString('hex');
const usernames = ['a', 'b'].map((x) => `Lab_web_${suffix}${x}`);
const identifier = `web_${suffix}`;
const password = 'Synthetic browser password ' + suffix;
const newPassword = 'Replacement browser password ' + suffix;
const fixture = (...args) => {
  try {
    return execFileSync('bash', ['scripts/phase5.sh', 'fixture', suffix, ...args], {
      encoding: 'utf8',
      timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error(`Lab fixture failed (${args[0]}), inspect the disposable lab.`);
  }
};
const form = (page, action) => page.locator(`form[data-action="${action}"]`);
const visible = async (locator) => {
  await locator.waitFor({ state: 'visible', timeout: 10000 });
};
const submit = async (page, action) => {
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    form(page, action).locator('button[type=submit]').click(),
  ]);
};
const fill = async (page, action, fields) => {
  for (const [name, value] of Object.entries(fields))
    await form(page, action).locator(`[name="${name}"]`).fill(value);
};
const token = async (page, action) => form(page, action).locator('[name=csrf]').inputValue();
const post = async (page, action, csrf, fields = {}, headers = { Origin: origin }) =>
  page.request.post(origin + '/action', {
    form: { action, csrf, ...fields },
    headers,
    maxRedirects: 0,
  });
const assertStatus = async (response, status) => assert.equal(response.status(), status);

test(
  'Phase 5 real Chromium / HTTPS / PHP / MySQL browser lifecycle',
  { timeout: 240000 },
  async () => {
    const browser = await chromium.launch();
    const contexts = [];
    const traces = new Set();
    const sessionName = '__Host-rep_session';
    const page = async () => {
      // Trust exception only for this disposable loopback certificate; no external requests are needed.
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      contexts.push(context);
      const p = await context.newPage();
      p.on('response', (r) => {
        const id = r.headers()['x-rep-trace-id'];
        if (r.request().method() === 'POST' && /^[0-9a-f]{32}$/.test(id ?? '')) traces.add(id);
      });
      return p;
    };
    const login = async (p, username, pass) => {
      await p.goto(origin + '/login');
      await fill(p, 'login', { username, password: pass });
      await submit(p, 'login');
      await visible(p.getByRole('heading', { name: 'This is the REP Home Page' }));
    };
    try {
      const guest = await page();
      await guest.goto(origin + '/');
      await visible(guest.getByRole('heading', { name: 'Login', exact: true }));
      assert.ok(guest.url().endsWith('/login'));
      await guest.goto(origin + '/login?utm_source=chatgpt.com');
      await visible(guest.getByRole('heading', { name: 'Login', exact: true }));
      assert.equal(
        (await guest.request.get(origin + '/login?utm_source=chatgpt.com&unknown=1')).status(),
        404,
      );
      assert.equal(
        (
          await guest.request.get(origin + '/reset_pswd?token=synthetic&utm_source=chatgpt.com')
        ).status(),
        404,
      );
      assert.equal(
        (
          await guest.request.get(origin + '/login?utm_source=chatgpt.com&utm_source=chatgpt.com')
        ).status(),
        404,
      );
      const forgotBeforeLogin = await guest
        .locator('form[data-action="login"]')
        .evaluate((form) => {
          const forgot = form.querySelector('a[href="/recovery"]'),
            submit = form.querySelector('button[type="submit"]');
          return !!forgot && !!submit && Boolean(forgot.compareDocumentPosition(submit) & 4);
        });
      assert.equal(forgotBeforeLogin, true);
      const loginCsrf = await token(guest, 'login');
      await assertStatus(
        await post(
          guest,
          'login',
          loginCsrf,
          { username: usernames[0], password },
          { Origin: 'https://attacker.invalid' },
        ),
        403,
      );
      await assertStatus(
        await post(guest, 'login', loginCsrf, { username: usernames[0], password }, {}),
        403,
      );
      await assertStatus(await post(guest, 'login', '', { username: usernames[0], password }), 403);
      await assertStatus(await post(guest, 'guest', loginCsrf), 403);
      // Genuine cross-origin form navigation. Even a guessed/known token cannot bypass Origin validation.
      const attacker = await guest.context().newPage();
      const guestCsrf = await token(guest, 'guest');
      await attacker.route('https://localhost:8444/', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<form method="post" action="${origin}/action"><input name="action" value="guest"><input name="csrf" value="${guestCsrf}"><button>Send</button></form>`,
        }),
      );
      await attacker.goto('https://localhost:8444/');
      const [cross] = await Promise.all([
        attacker.waitForNavigation(),
        attacker.getByRole('button', { name: 'Send' }).click(),
      ]);
      assert.equal(cross.status(), 403);
      await attacker.close();
      await submit(guest, 'guest');
      await visible(guest.getByText('Welcome Guest!', { exact: false }));
      assert.ok(!(await guest.context().cookies()).some((c) => c.name === sessionName));
      await guest.goto(origin + '/nation_manager');
      assert.equal(await form(guest, 'nation_create').count(), 0);
      await guest.goto(origin + '/guide');
      await visible(guest.getByRole('heading', { name: 'Guide', exact: true }));
      // Signup is a real browser POST and creates no session.
      const a = await page(),
        b = await page();
      for (const [p, username] of [
        [a, usernames[0]],
        [b, usernames[1]],
      ]) {
        await p.goto(origin + '/signup');
        await fill(p, 'signup', { username, password, password2: password });
        await submit(p, 'signup');
        assert.ok(p.url().endsWith('/login'));
        assert.ok(!(await p.context().cookies()).some((c) => c.name === sessionName));
      }
      // Attempted source-IP spoofing is stripped by the lab edge and never becomes a lease.
      await a
        .context()
        .setExtraHTTPHeaders({ 'X-REP-Client-IP': '8.8.8.8', 'X-Forwarded-For': '8.8.8.8' });
      await a.goto(origin + '/login');
      const preauth = await token(a, 'login');
      const beforeNonce = (await a.context().cookies()).find(
        (c) => c.name === '__Host-rep_csrf',
      ).value;
      await fill(a, 'login', { username: usernames[0], password });
      await submit(a, 'login');
      await visible(a.getByRole('heading', { name: 'This is the REP Home Page' }));
      const cookies = await a.context().cookies();
      const sc = cookies.find((c) => c.name === sessionName);
      const nonce = cookies.find((c) => c.name === '__Host-rep_csrf');
      assert.ok(
        sc &&
          sc.secure &&
          sc.httpOnly &&
          sc.sameSite === 'Lax' &&
          sc.path === '/' &&
          sc.domain === 'localhost',
      );
      assert.ok(sc.expires > Date.now() / 1000 && sc.expires <= Date.now() / 1000 + 86405);
      assert.ok(
        nonce?.secure && nonce.httpOnly && nonce.sameSite === 'Lax' && nonce.value !== beforeNonce,
      );
      assert.ok(!(await a.evaluate(() => document.cookie)).includes(sessionName));
      assert.match(await a.locator('#network').innerText(), /unknown/i);
      await assertStatus(await post(a, 'logout', preauth), 403);
      await login(b, usernames[1], password);
      // A real nation creation and an XSS canary, rendered literally, not as HTML.
      await a.goto(origin + '/nation_manager');
      await fill(a, 'nation_create', {
        identifier,
        displayName: '<img src=x onerror=alert(1)> ' + suffix,
      });
      await form(a, 'nation_create').locator('[name=color]').selectOption('dark_red');
      await form(a, 'nation_create').locator('[name=inviteOnly]').check();
      await submit(a, 'nation_create');
      const detail = a.url();
      assert.ok(detail.startsWith(origin + '/nation_view?id='));
      const id = new URL(detail).searchParams.get('id');
      assert.match(id, /^[1-9][0-9]*$/);
      await visible(
        a.getByRole('heading', { name: '*<img src=x onerror=alert(1)> ' + suffix + ' 🔒' }),
      );
      assert.equal(await a.locator('img[src="x"]').count(), 0);
      await b.goto(detail);
      assert.equal(await form(b, `delete:${id}`).count(), 0);
      // A user cannot use a form for a different target or add an asserted actor UID.
      await visible(
        b.getByText('Sending a new join request cancels any existing request to another nation.', {
          exact: true,
        }),
      );
      const applyToken = await token(b, `apply:${id}`);
      await assertStatus(await post(b, `apply:${id}`, applyToken, { userId: '1' }), 400);
      await assertStatus(await post(b, `delete:${id}`, applyToken, { confirm: '1' }), 403);
      await submit(b, `apply:${id}`);
      await guest.goto(detail);
      assert.equal(await guest.getByRole('heading', { name: 'Join Requests:' }).count(), 0);
      await a.goto(origin + '/nation_manager');
      await visible(a.getByRole('link', { name: 'Nation Manager (1)', exact: true }));
      await visible(
        a
          .locator('a[href="/nation_view?id=' + id + '"]')
          .filter({ hasText: 'View nation / manage (1)' }),
      );
      assert.equal(
        await a.locator('p b.color-dark_red').filter({ hasText: usernames[0] }).count(),
        1,
      );
      await b.goto(origin + '/nation_manager');
      assert.equal(
        await b.getByRole('link', { name: 'Nation Manager (1)', exact: true }).count(),
        0,
      );
      await a.goto(detail);
      await visible(a.getByRole('heading', { name: 'Join Requests:' }));
      const accept = a.locator(`form[data-action^="accept:${id}:"]`);
      assert.equal(await accept.count(), 1);
      const acceptAction = await accept.getAttribute('data-action');
      await submit(a, acceptAction);
      // Pending count cleared after acceptance.
      await a.goto(origin + '/nation_manager');
      assert.equal(
        await a.getByRole('link', { name: 'Nation Manager (1)', exact: true }).count(),
        0,
      );
      await visible(a.getByRole('link', { name: 'Nation Manager', exact: true }));
      const bId = acceptAction.split(':')[2];
      await b.goto(detail);
      await visible(b.locator(`form[data-action="leave:${id}:${bId}"]`));
      // Confirmed deletion/leadership transfer controls; unconfirmed deletion must not succeed.
      await a.goto(detail);
      const deleteToken = await token(a, `delete:${id}`);
      await assertStatus(await post(a, `delete:${id}`, deleteToken), 400);
      const transfer = `transfer:${id}:${bId}`;
      await form(a, transfer).locator('[name=confirm]').check();
      await submit(a, transfer);
      assert.equal(await form(a, `delete:${id}`).count(), 0);
      await b.goto(detail);
      await form(b, `delete:${id}`).locator('[name=confirm]').check();
      await submit(b, `delete:${id}`);
      assert.ok(b.url().endsWith('/nation_manager'));
      // Discord token is displayed once, no durable browser storage; cancellation succeeds.
      await a.goto(origin + '/');
      await fill(a, 'discord_challenge', { discordUsername: 'lab.web' });
      await submit(a, 'discord_challenge');
      const dc = await a.locator('#discord-token').innerText();
      assert.ok(/^[A-Za-z0-9_-]{43}$/.test(dc));
      assert.equal(await a.evaluate(() => localStorage.length), 0);
      await a.goto(origin + '/');
      await submit(a, 'discord_cancel');
      // Synthetic owner fixture supplies a known token to test browser consumption only. No real game delivery.
      const mc = fixture('mc', 'a');
      assert.ok(/^[A-Za-z0-9_-]{43}$/.test(mc));
      await b.goto(origin + '/verify_mc#' + mc);
      await b.waitForFunction(() => location.hash === '');
      await submit(b, 'minecraft_confirm');
      await visible(b.getByRole('alert'));
      assert.ok(!b.url().includes(mc));
      await a.goto(origin + '/verify_mc#' + mc);
      await a.waitForFunction(() => location.hash === '');
      assert.ok((await form(a, 'minecraft_confirm').locator('[name=token]').inputValue()) === mc);
      await submit(a, 'minecraft_confirm');
      await visible(a.getByText('Lab' + suffix, { exact: true }));
      await form(a, 'minecraft_unlink').locator('[name=confirm]').check();
      await submit(a, 'minecraft_unlink');
      await visible(a.getByText('Your Minecraft account is currently not verified.'));
      // Operator-style reset, no GET consumption; fragment cleared; both existing sessions revoked.
      const a2 = await page();
      await login(a2, usernames[0], password);
      const reset = fixture('reset', 'a');
      assert.ok(/^[A-Za-z0-9_-]{43}$/.test(reset));
      await guest.goto(origin + '/reset_pswd#' + reset);
      await guest.waitForFunction(() => location.hash === '');
      const query = await guest.request.get(
        origin + '/reset_pswd?token=' + randomBytes(32).toString('base64url'),
      );
      assert.equal(query.status(), 404);
      await submit(guest, 'reset_check');
      await visible(guest.getByText('The link is currently valid.', { exact: false }));
      await guest.goto(origin + '/reset_pswd#' + reset);
      await guest.waitForFunction(() => location.hash === '');
      await fill(guest, 'reset', { password: newPassword, password2: newPassword });
      await submit(guest, 'reset');
      assert.ok(guest.url().endsWith('/login'));
      await a.goto(origin + '/');
      assert.ok(!(await a.context().cookies()).some((c) => c.name === sessionName));
      await a2.goto(origin + '/');
      assert.ok(!(await a2.context().cookies()).some((c) => c.name === sessionName));
      await guest.goto(origin + '/reset_pswd#' + reset);
      await guest.waitForFunction(() => location.hash === '');
      await fill(guest, 'reset', { password, password2: password });
      await submit(guest, 'reset');
      await visible(guest.getByRole('alert'));
      await login(a, usernames[0], newPassword);
      await submit(a, 'logout');
      assert.ok(a.url().endsWith('/login'));
      assert.ok(!(await a.context().cookies()).some((c) => c.name === sessionName));
      assert.equal(fixture('leases', 'all'), 'No test leases: PASS');
      let logs;
      try {
        logs = execFileSync('bash', ['scripts/phase5.sh', 'logs'], {
          encoding: 'utf8',
          timeout: 30000,
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch {
        throw new Error('Could not inspect disposable service logs.');
      }
      for (const secret of [password, newPassword, sc.value, dc, mc, reset])
        assert.ok(!logs.includes(secret), 'Synthetic credential found in service output');
      console.log(
        'Browser authentication, CSRF, domain, linking, reset and no-spoofed-lease checks: PASS',
      );
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
      await browser.close();
      fixture('cleanup', 'all', ...traces);
    }
  },
);
