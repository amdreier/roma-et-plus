# Phase 6C.1 — Discord REST and durable provisioning

Development Mac and CI only. No production operations, new dependencies, privileges or migrations. Phase 6B.2 is the prerequisite. This checkpoint implements safe initial creation and ambiguous-outcome recovery, not full Discord reconciliation. Phase 6C.2 will implement membership, final labels/colors, Trusted role, active/private and archive permissions, retirement, complete member/role/channel observation and certification. Continuous scheduling remains Phase 6D.

## Color picker

The existing native select is retained with the original legacy Minecraft palette, name and exact #RRGGBB value for all 16 choices. The adjacent swatch uses external CSS and `:has(option:checked)`; no additional JS or inline style/CSP exception. Both create and edit forms use the same helper; canonical submitted color values and API validation are unchanged. The PHP test validates the mapping, selection and CSS rules. Manually confirm changing the selection updates the swatch in your browser.

## REST and ownership contract

- Fixed HTTPS Discord API v10 origin; redirect rejection, one in-flight request per client, at least one second between requests, bounded 12-second transport deadline and 4 MiB response. No application-level automatic retry of POST. Sanitize errors, no token/body logging. Respect Retry-After and body delay; propagate maximum observed delay into the Phase 6A finalizer. Conservative whole-client cooldown on exhausted buckets; missing/invalid 429 timing falls back to 300 seconds. The full multi-process rate limiter and long-running worker behavior remain later work.
- Lab preflight requires the authenticated bot to belong to exactly the configured single disposable guild, no Administrator/owner, required permissions and category type/guild and effective bot access. Bind the lab database to the explicit guild and active category; never reuse mappings across guilds. Use same test bot throughout; no concurrent manual edits.
- Only synthetic `rep_dc_lab` nation in a separate MySQL project. Existing worker grants used for intent/mapping updates, backend grant for observation requests, owner only for fixture setup/status/mode. Never start continuous scheduling in this phase.
- Create role with permissions 0, no hoist/mentionability. Create text/voice channels under the configured category with explicit @everyone View Channel denial (also Connect for voice) and explicit bot-only allow. Guild owner/administrators bypass channel denies by Discord design. No nation role assignment or grant yet. Verify readback including exact initial name, type, category, overwrite set, role permissions and current hierarchy. Use actual IDs, not human names, to manage known resources.
- A random UUID nonce defines `rep-lab-<nonce>` and exact audit reason `REP intent <nonce>`. Prepare and commit, then transition to attempted and commit before POST. No external calls in SQL transactions. Revalidate claimed snapshot immediately before remote calls (including after rate pacing). If persistence or preflight fails before send, stop; an attempted record without evidence still requires conservative recovery. A lost commit response cannot authorize replay.
- Persist a returned ID and resolved intent together, before subsequent verification. This records known ownership, not full convergence. If the nation retires during POST, retain that ID but never overwrite retirement phase. Reject stale database generation. If a resolved mapping is missing or inconsistent, do not recreate automatically. If an attempted intent has no ID, search audit log filtered by exact bot/action, require exactly one matching reason and target, then verify exact temporary marker and safe initial configuration before adopting. A full 100-entry audit page, ambiguous matches, missing evidence, wrong category/type, expired audit evidence or mismatch leaves the intent unresolved. No auto-create after an attempted intent, even after 429/4xx. Conservative lab policy; a future operator workflow can resolve known noncreation explicitly. No automated deletion in this checkpoint.
- The controlled step uses the existing `runLaneOnce` claim/heartbeat/finalization protocol. It always returns retry/pending after successful provisioning with code `DISCORD_PROVISIONED_NOT_RECONCILED`, preserving pending jobs and never advancing applied revision. A subsequent explicit step verifies existing resolved ID without POST. Retry deadline is persisted through the current generation/claim conditional finalizer. No automatic expired claim reclamation. Do not reset backoff, clear intents, or bypass lane claims to force progress.

## Installation and local tests

Use the Phase 6B.2 committed branch, or main after merge. Apply additive patch OR unzip the changed files archive. Run `node scripts/phase6c1-workspace.mjs` once (idempotent). It adds npm commands, exports Discord modules, and updates the PHP color picker and CSS. Run `npm ci`, `npm run format`, `npm run format:check`, `make check`, `php tests/unit/php-color-picker.php`, `npm run dc:protocol`. The six protocol tests use injected synthetic HTTP responses, no external network. Test rate limits, redirects, bounded responses, safe initial permissions, audit matching, guild preflight and role position change after create.

Run `npm run dc:test` twice, then `npm run dc:test-down`. This creates a separate `rep-phase6c-test` project from existing Phase 2 Compose config, using disposable credentials. Real MySQL tests simulate external create and lost response via a mock port; assert attempted is visible before the create, no duplicate POST, no recovery on missing evidence, mapping and intent atomically recorded, stale generation blocked, and in-flight retirement retains ownership without modifying phase. Tests clean their synthetic fixture. Do not use production data. Run regular website and earlier regression suites separately: `npm run web:setup`, `npm run web:test`, `npm run domain:test`, `npm run auth:test`, `make test-integration`, `make db-migrate`, `npm run web:down`. Check both create/edit color dropdown manually. `npm run mc:protocol`, `npm run mc:team-tests`; optionally run Phase 6A reconciliation suite. No changes to live Minecraft behavior.

## Disposable live guild

Reuse the separate Phase 1A test application and test guild. Enable Guild Members intent for the next checkpoint. Disable Administrator. Retain View Channels, Manage Channels, Manage Roles, View Audit Log, Read Message History and Connect; grant required access to a new empty category such as `REP Lab Active`. Put bot role above ordinary test roles. Enable Developer Mode and copy guild ID and category ID (not a channel inside it). Use same bot for each call. Do not use production guild, production bot, or actual member roles. No bot token is stored in the database, shell history, environment file or command arguments; the script reads from terminal without echo and pipes it to the ephemeral tools process over stdin.

```
GUILD='<test guild ID>'
CATEGORY='<test category ID>'
npm run dc:setup -- "$GUILD" "$CATEGORY" LAB
npm run dc:status
```

`rep-phase6c-live` has its own persistent volume. `.env.phase6c` is a private, ignored binding file containing only guild/category IDs, not a dotenv file and not a token. Do not delete/rebind this while resources exist. Status should show one nation, provisioning phase, no IDs, managed mode, applied revision NULL.

```
npm run dc:step -- role LAB lost
npm run dc:status
```

First step deliberately drops the returned creation ID before persistence, not a true network disconnect. Confirm exactly one new temporary role in Discord and MySQL `role` intent `attempted`, `resource_id` null. No nation role granted. Pending result and `DISCORD_SIMULATED_LOST` are expected. Once the reported `next_attempt_at` (UTC) has elapsed, run:

```
npm run dc:step -- role LAB
```

If audit evidence has not appeared, `DISCORD_INTENT_UNRESOLVED` is expected; retry observation after its durable deadline. Never clear the intent or create another role manually. When evidence is available, expect resolved intent and exactly same role ID recorded in both tables. Run again after deadline; same ID, no new role. If any other error, retain output and inspect actual guild before proceeding; do not force retries. A full audit page cannot certify uniqueness with this bounded lab implementation.

After each due deadline, execute:

```
npm run dc:step -- text LAB
npm run dc:step -- voice LAB
npm run dc:status
```

Verify each has unique temporary name, configured category, expected type, bot-only access (ordinary nonadmin member cannot see either), and exact ID mapped. All three intents resolved, resource phase still provisioning and applied revision NULL are expected. `DISCORD_PROVISIONED_NOT_RECONCILED` is expected after verified initial state. This is NOT complete nation reconciliation. Optional repeat text/voice to confirm no duplicates. No member role grant, final rename/color or archive/delete test yet.

```
npm run dc:disable
npm run dc:down
```

Keep live lab DB and exact resources for Phase 6C.2. Shutdown retains volume; it does not delete Discord resources. If abandoning lab, inspect and manually remove only exact confirmed synthetic IDs from status; retain ambiguous intents until manually resolved. Do not manually delete resources and then resume normal steps with their old mappings. Never remove a production category or unrelated role/channel. Do not reuse stale fixture DB after deleting its resources.

## Acceptance and limitations

- PHP picker test, manual UI preview and browser regressions pass.
- Six mock HTTP tests and repeatable real MySQL intent suite pass.
- Disposable live role lost-ID simulation recovers same role without duplicate POST; text/voice safe readback passes; ordinary member sees neither.
- All mappings durable, no false applied revision, no credentials committed; CI passes.
- Live Discord API and actual MySQL results must be validated by user; local development here cannot run Docker or full dependency-backed project. Standalone TS/HTTP mock and PHP tests have been executed. The implementation is a candidate until acceptance passes. No automated production reconciliation yet. Complete member pagination, resource-specific progress, permission/role updates and conservative archive behavior are Phase 6C.2. Thread inspection remains before any decision to delete a potentially valuable channel.
