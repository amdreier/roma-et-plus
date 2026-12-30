# Phase 5 — PHP website integration

Status: implementation candidate; run acceptance on the development Mac and CI. No production host, DNS, firewall, legacy database, game server or Discord changes. No schema migrations. Phase 4 must be complete. Use the existing disposable Phase 2 MySQL volume and Phase 3 pepper/credentials. Never copy real production credentials into this lab.

## Legacy-to-new feature inventory

Reviewed the supplied legacy login/signup/reset/home/guide/logout/guest/nation manager PHP pages, refactored nation manager and view, styles.css, and `node.zip` shared stylesheet and server-icon asset. Reuse the original alice-blue body, default document typography, compact forms, simple links, home icon/hover behavior, nation colors and leader/self markings, guide headings and informational content. Content is reworded where old claims no longer reflect the approved security model. No screenshot comparison to a live legacy site was performed. Original favicon `.ico` was not supplied; it is a remaining visual acceptance item. White nation text has a dark backing for legibility.

| Legacy feature | Phase 5 replacement | Acceptance |
|---|---|---|
| Login, signup, initial prompt | `/login`, `/signup`, POST `/action` | Browser signup creates no session; login sets opaque cookie; invalid credentials safe |
| Guest and logout | POST actions; legacy `/guestSignIn`, `/logout` GET show confirmation only | No guest DB identity; no GET revocation |
| Home and status refresh | `/` and `/romaetplus_home`, same server icon and Refresh link | Status unknown if mock/unavailable; no fabricated access |
| Login network access banner | Accurate initial signed notice, `/me/network`, bounded polling | Loopback unknown; no spoofed lease; applied proof deferred |
| Discord verify token | Home challenge, one-time display and expiry, cancel, confirmed unlink | Token issued, cancellation works; slash command Phase 7 |
| MC private link | Home request, `/verify_mc#TOKEN`, explicit POST confirmation and unlink | Synthetic token fixture exercises browser confirmation only; real private delivery Phase 6 |
| Password recovery | `/recovery`, `/reset_pswd#TOKEN` | Generic request response, optional POST validity check, one-use password reset, sessions revoked |
| Nation Manager | `/nation_manager?page=N`, detail `/nation_view?id=N` | Public roster includes approved names, bounded pagination; detail hosts forms rather than requesting all applicant lists |
| Create/modify/open/close nation | Same basic color/invite controls; immutable identifier and optional display name | Backend authority; open accepts eligible requests atomically |
| Join/request/cancel/accept/reject | Member/applicant actions | Role-appropriate forms, private applicant data, one request per user |
| Kick/leave/transfer/delete | Member/leader actions with explicit transfer/delete confirmation | Backend membership checks; no GET mutation |
| Guide and Discord command help | `/guide` with original section anchors and corrected instructions | No claims that live external features work yet |
| External login history, state management, bot commands, sync CLI | Existing design deferrals | Not added to browser scope |
| Shared portfolio, legacy `/node`, production assets and ingress | Infrastructure phase | Separate from REP; untouched |

Legacy GET `/api/verifyMC`, legacy reset query URLs, public direct API calls and legacy password hashes are deliberately not preserved as working credentials or endpoints. New token links use fragments and explicit POST. Old links must not remain usable after cutover. Canonical MC link route `/verify_mc#TOKEN`; reset/setup `/reset_pswd#TOKEN` (Phase 6/7 adapters must construct configured HTTPS origin, never browser host). Keep relevant legacy extensionless navigation paths. Owner should review actual screenshots and guide before release; pixel-perfect parity has not been established.

## Architecture and security

`npm run web:setup` extends the existing rep-phase2 project: existing `mysql` + `auth` backend (with domain routes), `web` PHP router and `web-edge` fixed local HTTPS gateway. Host publishes only 127.0.0.1:8443. The frontend has only its service secret and independent CSRF key, no MySQL credentials. The edge has only the generated self-signed TLS key/cert. No production credentials. Keep original rep-dev scaffold and smoke tests as regression-only; use the new integrated stack for application development. Worker/bot/agent scaffolds are not needed for Phase 5; real integrations later. No new production service: Node edge is a temporary lab stand-in for ingress. The PHP entrypoint deliberately refuses non-lab config. Phase 9 replaces lab TLS/source-IP configuration and built-in PHP server with reviewed deployment ingress/runtime, actual origin, scoped secrets, verified source preservation, and verified database TLS.

* Every browser mutation is a bounded POST to `/action`. The frontend verifies exact configured HTTPS Origin or same-origin Referer, signed double-submit CSRF bound to nonce, session and action/target IDs; allowlisted actions and fields. PHP sends only its private service credential and opaque session to fixed backend URL and allowlisted routes; actor is never asserted. Session and nonce cookies are `__Host-`, Secure, HttpOnly, SameSite=Lax, path `/`, no Domain; guest cookie is independent preference. Session expiry is at most backend expiry and 24 hours. Login and logout rotate nonce, reset clears local session; invalid session clears on read. Logout on uncertain transport clears local cookie and reports revocation unconfirmed. No automatic mutation retries. Backend validates every domain authorization.
* Fragment token JS immediately replaces history URL without fragment and copies only a canonical 32-byte token to form fields. Token pages do not load third-party resources. Proxy rejects query token URLs without forwarding or logging them. Token validity check is optional, POST only; after it, reopen original private link. POST consumption is explicit and MC requires same logged-in account. Raw tokens are not put in browser storage. Do not share raw tokens even from test output. **Referrer-policy clarification:** use `same-origin` on these fragment-only pages, which sends no cross-origin referrer and never transmits URL fragments; `no-referrer` may cause browsers to serialize `Origin` as null for ordinary form navigation. Do not relax Origin validation to accept null. Production query-token fallback, if ever needed, would require a separate reviewed redaction/no-referrer design. CSP restricts script/style/connect/image/form to self and prohibits frames/base; escape text/attributes; only fixed color CSS classes. No inline JS. HSTS deferred until production TLS validated.
* PHP never forwards browser-supplied IP information. The isolated lab cannot verify a public client IPv4; network status unknown is expected, and no browser login lease should appear. Phase 8/9 and cutover verify real public source preservation. Login preserves initial network status in a signed, session-bound 60-second presentation cookie (not authorization). Read-only network refresh at most three attempts when pending. Status reports global integration observations; no claim of game reachability.
* Node TLS gateway enforces fixed host/route and body limits; no arbitrary forwarding, no query-token logging; forwards only selected browser form headers. No change to database authentication policy. HTTPS uses a self-signed localhost certificate generated using OpenSSL and stored base64 in ignored `.env.phase5` with mode 0600. Browser automation uses a test-only certificate exception, not a production certificate verification policy. Do not install a CA or disable TLS verification globally. Use exact `https://localhost:8443`, not IP/HTTP. Manual browser may require a one-time localhost certificate exception.
* Confirmed Phase 4 clarification for Phase 6: password recovery and linking private delivery require exact UUID execution on an authenticated online player, never username fallback. Scoreboard is intrinsically name-based and eventual; permit offline username assignment using a previously verified name when no conflicting ownership observation exists; refresh names on reconnect and remove stale entries. Accept transient stale membership risk; not a security boundary. No schema change.

## Local acceptance commands

From clean completed Phase 4 branch (use main if merged):

```sh
git switch -c phase-05-frontend
git apply --check ~/Downloads/rep-phase5.patch
git apply ~/Downloads/rep-phase5.patch
node scripts/phase5-workspace.mjs
nvm use
npm install
npm ci
npm run format
npm run format:check
make check
php tests/unit/php-foundation.php
php tests/unit/php-auth.php
php tests/unit/php-web.php
npx playwright install chromium
npm run web:setup
npm run web:status
```

Patch adds files only; workspace script idempotently adds npm commands and exact development-only `playwright` version; commit lockfile. Alternative: `unzip -n ~/Downloads/rep-phase5.zip -d .`, then workspace script. Do not apply both. Ensure Docker Desktop and OpenSSL available. Do not delete `.env.phase2`/`.env.phase3` or volumes. Keep existing `mysql2` retrieval restriction and all-profile auth shutdown fixes. `.env.phase5` is ignored; check `ls -l .env.phase5` and `git check-ignore .env.phase5` without printing contents. `npm run web:setup` reuses database, runs prior migration verification/grants and rebuilds services. Open exact URL above; no live external operations. `npm run web:test` restarts lab auth to reset rate-limit windows, then runs headless Chromium against real HTTPS/PHP/Express/MySQL. Do not run against valuable data or alongside other tests/manual mutations. New fixtures are restricted to lab config, disabled integrations and per-run random synthetic account names and nation identifier; issue synthetic MC/reset tokens via owner connection, not HTTP backdoor. Clean up only identified test users, resources and correlated reconcile jobs; desired revisions are not rewound. On a failure keep output sanitized; inspect leftover `Lab_web_...`/`web_...` rows if cleanup fails; do not broadly delete records or reset volume without review. Tests don't prove production external token delivery, native browser IPv4 extraction or real worker application.

```sh
npm run web:test
npm run web:test
npm run domain:test
npm run auth:test
make test-integration
make db-migrate
```

Run sequentially. Migration unchanged. Old tests may warn about orphaned services because they use a subset of compose files; don't remove orphans while web is active. `npm run web:down` uses all files and profiles, removes project containers/networks, preserves volume. `auth:down` not the preferred cleanup while web is running. Then `make dev; make smoke-test; make dev-down` for scaffold regression. Confirm `docker ps -a --filter network=rep-phase2_default` empty. No production changes.

Manual UI review: open fresh private browser window to localhost, select guest, browse guide and roster; signup/login with synthetic account; create invite-only nation, use second account for request/cancel/accept, open/close, transfer/leave/delete; check source status is unknown and no actual integration is asserted. Compare legacy icon/layout/content and owner-approved colors. Request MC link reports unavailable; Discord challenge is displayed with explanation that bot not active. For manual reset use `bash scripts/phase3.sh operator-setup Lab_WebExample` and open `https://localhost:8443/reset_pswd#TOKEN` in browser (replace TOKEN privately); don't paste credential into shell history or logs. Manual test users remain in disposable DB; automated test cleans its own records. Avoid real usernames/passwords. Browser suite also attempts cross-origin and missing-origin submissions, action substitution, guest hidden mutation forms, actor field injection, XSS display-name canary, secure cookie flags and rotation, two sessions revoked on reset, replay rejected, query URLs blocked and synthetic credential absence from service logs. Backend suites cover additional domain branches. Real browser testing in this environment was blocked by administrator policy; full browser/DB test remains the user's acceptance gate.

```sh
npm run web:down
make dev
make smoke-test
make dev-down
make check
php tests/unit/php-web.php
git diff --check
git status --short
git check-ignore .env .env.phase2 .env.phase3 .env.phase5
git add -A
git diff --cached --stat
git diff --cached --check
git commit -m 'feat: connect PHP website to authenticated domain API'
git push -u origin phase-05-frontend
```

Review staged files for secrets. New CI `.github/workflows/frontend.yml` installs Chromium, initializes lab and runs browser suite twice; retain all earlier workflows. Merge only after all are green and manual visual parity review is acceptable. Phase 6 then implements real integration adapters, reconciliation and optional log collector; Phase 7 bot/CLI, Phase 8 agent, later deployment.
