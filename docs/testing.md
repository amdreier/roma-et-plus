# Testing and release acceptance

[Design index](README.md) · [Requirements](requirements.md) · [Migration](migration.md)

## 1. Test strategy

Use Vitest for TypeScript and PHP lint plus HTTP end-to-end tests. Real disposable MySQL (same major/minor as production) for transactions; no SQLite substitute for lock/constraint tests. Inject clocks and external adapters. Fake Discord/Minecraft/agent implement the same typed contracts and allow delays, timeouts, unknown outcomes, partial data, permission failures and duplicate operations. Default development profile never reaches production or manipulates host firewall. Separate optional disposable vanilla server and dedicated test guild/bot for real protocol validation. Do not use production guild/world as automated fixture.

Test layers: pure validators/password/token helpers and domain rules; repository/transaction integration; private API and authentication; PHP form/render/browser flows; worker state machine and external reconciliation; image startup/Compose; isolated infrastructure and external-network smoke tests. CI runs deterministic suites, actual protocol checks run manually where external credentials or network are required. Prioritize invariants and negative tests over coverage percentage.

## 2. Required application cases

| ID | Scenario | Expected result |
|---|---|---|
| T-A1 | Signup duplicate case variant, malformed username/password, unknown fields | Validation/unique conflict, no partial user |
| T-A2 | Valid/invalid password, pending user, malformed hash, bounded concurrent hashing | Correct auth; no unhandled throw or resource exhaustion; generic failure |
| T-A3 | Expired cookie, logout, reset, login/reset race | No revoked session survives, max 24h, no new session from old verified hash |
| T-A6 | Login metadata and pepper | Successful session issuance updates last_login_at/count atomically; failed auth, rollback, reset and reuse do not increment; fresh random salts, wrong/missing pepper fail closed; malformed hash/version/parameter bounds enforced |
| T-A4 | Cross-site login/logout/reset/leader POST, spoofed user ID, missing service key | Rejected; no state change |
| T-A5 | Guest navigation and public roster | Initial login selection, guest read-only, no DB guest or mutation privileges |
| T-A8 | Token generation, expiry, supersession, concurrent consume, GET prefetch | One successful consumption maximum; GET no effect; no plaintext stored/logged |
| T-A7 | Password reset via Discord and conditional MC, wrong ID/name, offline player, no link | Private proof only; generic public recovery; no network bypass |
| T-L1 | Two users link same Discord snowflake/MC UUID concurrently | One succeeds; unique constraint, no silent transfer |
| T-L2 | Wrong Discord expected username, token or guild; MC token used by wrong website user | Reject; no link |
| T-L3 | Unlink then relink different account; stale reset/challenge token | Old access eventually removed; tokens invalidated; new account synced |
| T-L4 | Minecraft profile rename or Discord guild leave/rejoin | Stable ID association preserved; no wrong-name recovery; role restored when appropriate |
| T-N1 | Concurrent create/join/request for one user | At most one membership, request cleared, no leaderless nation |
| T-N2 | Leader tries to leave/kick self; nonleader changes policy/leader | Reject, unchanged state |
| T-N3 | Transfer leadership then leave; state leader leaves | Valid leader membership, state leadership cleared |
| T-N4 | Request replacement, stale accept, cancel versus accept | Correct target and eligibility rechecked |
| T-N5 | Open nation versus concurrent join/request/cancel | Eligible applicants accepted atomically; no requests remain to open nation |
| T-N6 | Delete nation with members/states/requests | All affiliations cleared, retirement survives delete, outbox atomic |
| T-N7 | Concurrent delete/recreate same identifier | New historical ID, no old Discord cleanup affects new resources |
| T-N8 | Failure after domain SQL but before outbox insert/commit | Whole transaction rolled back; no lost desired-state notification |
| T-N9 | Invalid state/nation composite relationship, invalid role/leader | DB constraint or transaction rejects |
| T-N10 | CLI and web simultaneous mutation | Same mutex/invariants, no privilege path bypass |
| T-I1 | Login valid IPv4, shared IP renewal, expiry, logout | 30-day lease union, logout no revoke; no stale allow on expired last lease |
| T-I3 | Login-to-firewall latency, timeout, worker/agent outage | Fast due-job discovery; bounded postcommit wait ≤2s plus normal response overhead; no locks held during wait; login remains successful and pending accurately; subsequent refresh confirms only current covered lease |
| T-I2 | Spoofed XFF/CF header, malformed/private IP, IPv6-only visitor | No unauthorized lease; website may still log in with diagnostic |
| T-B1 | Wrong guild/channel/Trusted role, unauthorized slash commands | Reject before side effect; role checks explicit |
| T-B2 | Whitelist command success/failure/ambiguous response | Native readback required; optional role applied only for explicit target after whitelist |
| T-F1 | HTML/attribute/JSON injection, invalid CSS color, open redirect | Output escaped, controlled colors, safe redirect |
| T-F2 | Backend down/timeout or lost mutation response | Error shown accurately; no automatic ambiguous mutation replay |

## 3. Synchronization and failure injection

| ID | Scenario | Expected result |
|---|---|---|
| T-S1 | Worker terminated before/after claim or after remote success before completion | Expired claim recovered; reconcile actual state; no duplicate ownership |
| T-S2 | Discord unavailable while Minecraft/firewall healthy | Independent lanes progress, retry status visible |
| T-S3 | Failed DB read or incomplete external list | No destructive plan from partial/empty interpretation |
| T-S4 | Older reconcile job after later desired change | Fixed coherent snapshot; useful partial progress without false convergence; newer requests remain |
| T-S5 | Discord role/channel creation response lost | Recover only proven intent; ambiguous case blocked, no blind duplicate |
| T-S6 | Existing unrelated role with same name, privileged role target | Never assign/delete; role hierarchy and ID checks |
| T-S7 | Nonempty/empty/unknown history on deletion | Archive/delete/archive respectively; no leaked private access |
| T-S8 | Same-name nation recreated while old retirement pending | Only historical mapped IDs modified; archive unique |
| T-S9 | Discord member leaves while syncing, pagination error | Expected absence deferred; incomplete enumeration fails safe |
| T-S10 | RCON returns success-like text for failed command or timeout | Readback/typed outcome; retry or block; no false confirmation |
| T-S11 | Worker restarts while DB temporarily unavailable | Existing durable work remains; no inferred empty desired state |
| T-S12 | Firewall snapshot stale, expired, malformed, duplicate IP, restart | Reject bad/stale; max valid expiry; no extension; current snapshot restores |
| T-S13 | Atomic set update fails | Existing guard/lease timeouts remain, retry |
| T-S14 | API commits mutation then HTTP response lost | Read current authoritative state; no double action by automatic retry |
| T-S16 | Trace propagation and coalesced/retried work | Valid trace across PHP/backend/outbox/worker/agent, distinct request IDs and execution traces; preserve all originating job links; no raw secrets/IP history in logs |
| T-S15 | Migration/seed rerun | Idempotent where promised; refuse incompatible/partial migration; no duplicate fixture data |

## 4. Real integration gates (before production)

These tests require real protocols, not just mocks. Record versions, setup, expected and actual result in a private run log; keep sanitized test summary in repo. Failed mandatory gate blocks corresponding cutover; conditional collector failure defers that feature, not the core deployment.

| Gate | Required evidence |
|---|---|
| G-MC | Exact pinned server/image/Java boots copied test world; native whitelist and online mode; RCON actual team identifiers, membership, UUID lookup, names/renames/offline behavior, color/display syntax, private clickable recovery and logging; unknown response parser fails closed. |
| G-MC-LOG (conditional) | Real vanilla UUID/IP successful login correlation, concurrent players, rename, chat spoof, failed login, rotation/compression, midnight, collector restart, lost ACK, DB outage and gaps. Enable only if reliable; otherwise defer and document. |
| G-MC-UPGRADE | Disposable copy: pin version/image/Java, graceful stop, verify full pre-upgrade backup, test target commands/log parser if enabled and rollback restoring data; no automatic update on ordinary restart. |
| G-DC | Separate guild, restricted bot permissions (no Administrator), role hierarchy, private channel overwrite behavior, message history query, archive permissions, actual REST enumeration/pagination, provisioning intent recovery, slash commands; demonstrate unrelated role cannot be modified by REP. |
| G-IP | External authorized and unauthorized IPv4 paths; ingress real IP; spoofed headers; denied IPv6; no alternate NodePort/forwarding bypass; expiry and established connection semantics; shared IP; set update failure; agent restart, host reboot and firewall reload fail closed. |
| G-SSH | Current remote SSH through existing forwarding remains reachable on both hosts, Ethernet and intended Wi-Fi failover path; timed rollback verified before host changes. |
| G-TLS | Both sites, original hostnames, portfolio `/node` and extensionless routes; trusted origin certificate and Cloudflare Full (Strict); ACME renewal/staging and persistent storage. |
| G-DNS | Original Minecraft address works through real Java client; SRV and DNS-only records correct; ddclient updates all expected IPv4 names without competing wrong updates. |
| G-STOR | Node-local PV binding and Retain behavior; MySQL restart retains seed; Minecraft graceful save/restart preserves world; readable pre-cutover DB/world backups and restore rehearsal. |
| G-OPS | kubectl logs/health, CLI actions, migration job and rollback procedure; no production credentials in repo/image/CI/logs; actual release digests recorded. |
| G-PERF | Observe node memory/CPU/disk and game tick behavior; scrypt concurrency memory budget; probes and termination deadlines reasonable. |

## 5. Acceptance checklist

Release candidate passes CI, all critical application and sync tests, appropriate real gates, and documented review of deferred failures. Owner verifies seed data and explicit cleanup plan, screenshots or direct browser checks for unchanged frontend content, login/signup/guest, supported account links and recovery (Minecraft independently gated), join/requests/leader/delete, private Discord archive, game status and authorization, `/whitelist`, operator CLI and independent process restarts. Verify no legacy writer remains active. Check public management ports from outside: RCON/agent/MySQL/K3s not reachable; SSH remains intentionally reachable. Record release tag, schema version, infrastructure revision and known limitations. Do not declare success based solely on green Kubernetes pods. No claim that tests in this document have already run.

## 6. Additional v0.2 contract checks

- CLI root and every nested/leaf command support help, --help and -h without config, network, DB or secrets; version and invalid argument exit codes deterministic.
- Unversioned internal paths only, correct contract/release headers, incompatible or missing contract rejected before mutation, probes exempt; mixed deployment compatibility or coordinated maintenance tested.
- Collector ingestion only accepts scoped credential and structured validated records, identical event replay is idempotent, conflicting event ID rejected; no state/lease mutation and no public history. Historical UUID lookup across link/unlink/rename, IPv4 and IPv6 normalization, no automatic history expiration.
- Benchmark HMAC+scrypt concurrency and memory, verify pepper backup restoration in isolated environment; no pepper in logs, fixtures or DB.
- Upgrade failure injection: missing backup, failed save, insufficient capacity, incompatible adapter, world load failure, rollback restores snapshot and old pinned runtime, maintenance guard and SSH preserved.

## 7. Additional v0.3 tests and phase gates

| ID | Scenario | Expected |
|---|---|---|
| T-R01 | Recovery observes identity, unlink/relink ABA or auth_version changes before issuance | Revalidation fails, no usable new token |
| T-R02 | Reset/link/unlink/logout races with issue/consume/mutation | Consistent user locks, invalidation policy, no stale commit; ordinary logout preserves independent Discord challenge |
| T-R03 | Spoofed/duplicate client IP, fabricated usernames, distributed guesses | One trusted assertion, bounded limiter/hash queue, no trivial account-wide lockout |
| T-R04 | Concurrent new distinct lease admission at capacity, shared renewal | No oversubscription; website session succeeds, explicit capacity status; no truncation |
| T-R05 | Continuous mutations, mixed pass, observation arrives mid-pass or lower ID commits late | Useful progress; coherent convergence only; exact covered IDs completed, no lost requests |
| T-R06 | Blocked intent plus unrelated revocation, new work during Retry-After | Independent safe operations, no dependency backoff bypass |
| T-R07 | Agent restarts, delayed old-instance request, concurrent older/newer snapshots, ambiguous batch | Reject wrong instance/generation/stale revision; serialize, invalidate uncertain confirmation |
| T-R08 | Clock offset/steps/suspend, expired element, altered guard | Conservative timeout/refuse new grants, fail-safe path, preserve SSH |
| T-R09 | Restore old DB with newer Discord resources and collector cursor | Fresh generation, modes disabled/observe, recover ownership, replay or report gaps; no orphan deletion |
| T-R10 | Migration concurrent runner, lock connection loss, partial DDL, checksum mismatch | Dedicated same connection, no automatic resume, inspect partial history |
| T-R11 | Worker attempts credential/history reads and desired-state writes | MySQL denies; legitimate snapshot and metadata operations succeed |
| T-R12 | Discord prepared/attempted crash before/after request; transparent retry | Conservative intent inspection, no blind duplicate create |
| T-R13 | Empty parent channel with retained threads, unrelated overwrites | Archive on uncertainty, verify effective private permissions |
| T-R14 | Maintenance stopped writer still remote ambiguous; forced pod deletion | No destructive dependent action until termination/outcome established |
| T-R15 | Minecraft UUID delivery, log exposure, rename/name reuse, non-op whitelist, same-name ambiguous login | Exact identity and acceptable secrecy or defer; truthful scoreboard/whitelist contract; discard ambiguous history |
| T-R16 | Public forwarding under guard; ordinary login unavailable until test complete | Denied external test, controlled authorization only, game native whitelist and SSH intact |

[Phase 1A results](implementation/phase-01a-results.md) establish feasibility, not production correctness. Verify UUID-constrained online team joins and offline no-op, exact-recipient tellraw and offline/reconnect, redaction on malformed commands, actual link/reset URLs, cached-name collisions and stale scoreboard removal, UUID whitelist readback or narrower outcomes, audit recovery with lost response and no transparent POST retry, category/thread access and archive-on-uncertainty. Optional unsupported feature may be deferred. Phase 2 validates database, Phase 3 backend auth/mocks, Phase 5 actual browser CSRF, Phase 6 actual external delivery, Phase 8 host firewall tests, Phase 12 production acceptance. None is interchangeable.
