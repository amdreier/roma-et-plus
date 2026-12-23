# Operations and administration

[Design index](README.md) · [Infrastructure](infrastructure.md) · [Migration](migration.md)

## 1. Operational model

One owner with existing SSH and Kubernetes administration access. No app admin role or dashboard. Owner uses a CLI packaged with backend and authorized by restricted cluster exec access; calls the exact same domain services, with explicit operator authorization context not reachable from the web. No generic direct SQL editing, arbitrary RCON endpoint, or direct external edits for managed resources. CLI should evolve whenever a recurring manual operation is discovered. Privileged actions log operator context (trusted operator session/context, not an independently verified human identity), command, target IDs, outcome and trace/request IDs; never plaintext reset links in audit logs. CLI output containing one-time link is printed only to the invoking terminal, not stored in logs or JSON by default.

## 2. CLI contract (proposed)

`repctl` uses Commander.js with nested command parsing. Every command and subcommand supports `--help` / `-h` and a `help` form (e.g. `repctl user help`, `repctl nation member add help`); support root `--version`. Resolve help/version before loading runtime configuration, secrets, network or DB connections. Define descriptions, examples, flags, consequences and exit codes at command definition; test nested and invalid usage. `repctl` uses readable text by default, optional `--json` for nonsecret results, stable exit codes (0 success, 1 operational error, 2 invalid usage, 3 conflict/blocked, 4 uncertain result). Destructive commands require explicit confirmation or `--yes` with target and environment; bulk changes have dry-run. Validate production context/namespace, reject conflicting flags, report committed vs queued state separately. Domain CLI commands use backend DB credentials inside the trusted backend runtime, not owner-supplied arbitrary SQL. Integration-only inspection/adoption commands run in the worker runtime with its existing integration credentials and restricted metadata permissions; the backend is not given a Discord token merely to implement the CLI. Stop all conflicting writers and verify actual termination before changing resource ownership metadata; run the worker-side maintenance CLI as a one-shot process with its scoped credentials, not by restarting the worker loop. Exact syntax below guides implementation, not executable commands today.

| Command | Purpose / semantics |
|---|---|
| `user list`, `user inspect --username NAME` | Redacted account metadata, including last login and login count; no hashes/tokens |
| `user create --username NAME` | Pending password setup; unique username |
| `user issue-password-reset --username NAME` | One-time setup/recovery link; supersedes old token |
| `user revoke-sessions --username NAME` | Invalidate all sessions atomically |
| `user link --username NAME --service minecraft --uuid UUID --external-name NAME` | Explicit owner-verified seed association; uniqueness and normal sync |
| `user link --username NAME --service discord --discord-id ID --external-name NAME` | Same for Discord; owner verifies actual identity |
| `user unlink --username NAME --service SERVICE` | Reuse unlink logic; clear dependent tokens and sync |
| `user delete --username NAME` | Reject active nation leader until transfer/delete; remove leases and linked membership |
| `nation list`, `nation inspect --identifier ID` | Desired membership and integration observations |
| `nation create --identifier ID --display-name NAME --leader USER --color COLOR` | Same creation invariants; optional invite-only flag |
| `nation member add --nation ID --user USER` | Owner-authorized membership; target unaffiliated, clear request |
| `nation member remove --nation ID --user USER` | Leader cannot be removed; state cleanup |
| `nation transfer-leader --nation ID --user USER` | Existing member only |
| `nation update --identifier ID ...` | Same display/color/policy operations |
| `nation delete --identifier ID` | Confirm, transaction and durable retirement |
| `sync status`, `sync plan --service SERVICE` | Last applied revisions, queue/blocked work; plan is read-only |
| `sync all`, `sync nation --identifier ID`, `sync user --username NAME` | Queue relevant service full reconciliation; not direct RCON/Discord writes |
| `outbox list --status blocked`, `outbox inspect --id ID`, `outbox retry --id ID` | Redacted inspection, explicitly reschedule resolved failure; don't blindly retry ambiguous creation |
| `resources adopt --nation ID --kind KIND --resource-id ID` | Verify correct guild/type/category/role hierarchy and uniqueness; explicitly adopt with confirmation |
| `resources resolve-intent --id ID ...` | Operator resolves ambiguous provisioning after inspection; no automatic guessed match |
| `access list`, `access inspect --user USER`, `access revoke --user USER` | Owner-only private lease inspection/revoke; respects shared IP union; no player-facing controls |
| `minecraft logins list --uuid UUID` (conditional) | Owner-only bounded history, optional user/IP/time filters; no public visibility or automatic retention |
| `access reconcile` | Queue current lease snapshot; no direct arbitrary firewall commands |

Minimum initial CLI: user create/link/reset, nation create/member/leader, resource adoption, sync plan/request/status, outbox inspection/retry. Other safe owner operations implemented as needed before relevant feature/migration; exact command UI reviewed during coding. CLI dry-run runs in the worker runtime, uses the same planner in read-only mode and performs no external mutations. Resource adoption runs as a one-shot worker-side CLI after conflicting processes have terminated, and records approved metadata after checking actual resources; domain mutations remain in backend services. Actual destructive Minecraft cleanup has explicit initial approval; owner can inspect plan and enable durable managed mode via explicit owner operation. No arbitrary `--force` to bypass invariants.

## 3. Automation interface

| Command | Expected result |
|---|---|
| `make setup` | Prerequisites check, `npm ci`, safe local config initialization |
| `make dev`, `make dev-down` | Start/stop mock Compose environment; no production actions |
| `make lint`, `make typecheck`, `make test` | Static checks and unit tests |
| `make test-integration`, `make test-e2e`, `make check` | Disposable DB, mocked integrations, all gates |
| `make build` | Build versioned images, no secret inputs |
| `make deploy RELEASE=...` | Validate context, render/apply explicit versioned overlay; wait rollout |
| `make migrate RELEASE=...` | Exclusive migration Job and verification |
| `make minecraft-status`, `make minecraft-verify` | Read-only game version/readiness and adapter compatibility checks |
| `make minecraft-backup` | Explicit consistent stopped-world backup, checksum and verify restore/readability; maintenance required |
| `make minecraft-upgrade VERSION=...` | Controlled version upgrade using approved pinned image and backup; see section 7 |
| `make status`, `make smoke-test` | Inspect deployment and non-destructive checks |

Private infrastructure repo has host bootstrap, network/firewall configuration, cluster installation, ingress setup, preflight and verification scripts. All scripts check context/target, fail on missing inputs, avoid rewriting unrelated rules, make safe repeatable operations idempotent, and document actions not automatable (router, Discord permissions, secret provisioning). Keep deploy separate from migrations and destructive cleanup; explicit approval for each. No auto-production deploy on git push.

## 4. Health, logging and lifecycle

Use JSON structured logs to stdout/stderr, UTC timestamp, level, service, release, contract version where applicable, traceId, requestId, jobId, revision, action, duration, safe error code, retries. Include originTraceId for durable work and distinct execution trace for worker passes; log covered job IDs/revisions even when coalesced, in bounded records. Use AsyncLocalStorage in Node and per-request context in PHP, propagate W3C traceparent and X-Request-ID internally. No distributed tracing service required. Logs without an incoming request (startup, scheduler, CLI, health) carry generated local context as appropriate. Do not dump environment, request body, headers, raw RCON output, password/token/link, private IP list or exception objects containing secrets. Log external failure with sanitized cause. CLI may deliberately show private lease data only to owner. Retention via container runtime/journald rotation; not a permanent audit store. No monitoring stack initially; optional metrics-server for resource inspection.

| Component | Liveness | Readiness / operational status |
|---|---|---|
| PHP | HTTP process serves minimal local probe | Template/API config valid; backend failures rendered as unavailable, no liveness dependency |
| Backend | Event loop/HTTP functioning | DB ping, compatible schema, valid startup config; external integrations do not gate readiness |
| Worker | Scheduler/event loop functioning | DB/schema reachable; per-lane backlog, last success/error separate |
| Bot | Process/Gateway loop functioning | Gateway ready, commands configured; backend outage reported without restart loop |
| Agent | HTTP process functioning | Effective expected guard rules/hooks/port/IPv6 policy verified, clock/config valid; applied generation/revision/instance/freshness separately |
| Collector (conditional) | Independent process health | Cursor/backlog, last ingestion, gaps; never a game readiness gate |
| MySQL | Local server probe | Accepts authenticated query, schema job separate |
| Minecraft | Image-supported local health | World loaded, server responding; probe not public game-port bypass |

Health payloads minimal, internal. Startup probes allow slow game start and DB initialization. Dependency outages should not cause liveness failures/restart storms. Node SIGTERM: stop accepting requests/work, stop scheduling, wait bounded in-flight operations, release claims if safe or let expiry recover, close pools/Gateway/RCON, exit. Worker rollout uses Recreate; confirm prior pod stopped before replacement. Minecraft termination uses graceful stop/save; test world restart. Never force delete stateful workloads while old process may still write.

## 5. Runbook summaries

Examples assume approved namespace `rep` and workload names; commands are illustrative until manifests exist.

```sh
kubectl -n rep get pods -o wide
kubectl -n rep get deploy,sts,svc,pvc
kubectl -n rep logs deployment/backend --tail=100
kubectl -n rep logs deployment/worker --previous
kubectl -n rep rollout restart deployment/discord-bot
kubectl -n rep rollout status deployment/discord-bot
kubectl -n rep rollout restart statefulset/minecraft
kubectl -n rep rollout status statefulset/minecraft
kubectl -n rep exec deployment/backend -- repctl sync status
```

| Symptom | Check / action |
|---|---|
| Login fails | Backend readiness, DB status, rate limit, ingress request ID; never inspect passwords |
| Website saved but roles/team absent | Desired/applied revision, blocked jobs, external health, mapped IDs; enqueue sync after resolving issue |
| Old role still present | Treat as stale access, inspect owned-role diff, prioritize reconciliation, manually restrict access if urgent and record intervention |
| New login cannot join game | Source IPv4 trusted path, active lease, applied revision, agent guard status, router forwarding, native whitelist; no public RCON test |
| Firewall protection uncertain | Close game forwarding or stop Minecraft; preserve SSH; restore guard and run external tests before reopening |
| Discord create ambiguous | Inspect intent and guild audit evidence, explicitly adopt or resolve; don't recreate based on name alone |
| Worker down | Check prior pod terminated, DB and claims; restart, wait lease recovery; do not start competing worker |
| DB disk pressure | Stop nonessential writes, inspect disk, snapshot/backup if safe, expand storage; never delete PV to restart |
| Minecraft crash | Check prior logs, memory and world state; restore from verified backup if needed, avoid repeated forced starts |
| Ingress TLS fails | Inspect ACME staging/production config, DNS update, certificate persistence, Cloudflare mode; keep known-good host fallback until validated |
| Host networking failure | Keep existing SSH sessions, use Wi-Fi path or physical access; timed rollback, don't run blanket firewall reset |

## 6. Backup and release safety

Before cutover capture verified logical DB dump (including legacy data, securely stored), consistent stopped-world copy including whitelist/ops/bans/datapacks, relevant service configs, existing DNS/router/firewall rules, and Discord resource inventory. Store backup on separate accessible media/host; verify restore/readability and checksums. Existing server backup is useful but take a fresh pre-cutover snapshot. Document exact image versions, applied migrations and configuration version. Back up the fresh password pepper securely and separately from the DB; verify it is recoverable without logging it. Long-term scheduled backup/retention design deferred; do not conflate local PV with backup. If credentials exposed publicly rotate promptly; otherwise rotate legacy service tokens during controlled cutover and test new secrets before revoking old. No rollback should re-expose public RCON or revert to known unsafe secret practices.

## 7. Minecraft version upgrade runbook

The commands above are planned interfaces, not implemented yet. An operator selects an explicit target game version and reviewed compatible Java/image digest; update the version-controlled deployment configuration (no runtime-only drift). A normal pod restart uses the same pinned version.

1. Preflight target context, release, disk/backup capacity, compatible image and Java; run adapter tests against disposable target server and preferably a copy of the world. Verify native whitelist, teams/UUIDs, status, private links and conditional log ingestion. Refuse unsupported target or missing approved backup destination.
2. Enter maintenance: notify players, close public game admission via guarded infrastructure, preserve SSH, stop new conflicting requests, gracefully stop backend/bot/worker and other conflicting writers, verify actual termination, inspect ambiguous remote outcomes. Unrelated availability is not required during maintenance.
3. Gracefully save and stop server, ensure workload remains stopped (e.g. scale StatefulSet to zero), verify process termination. Back up complete persistent game data, config, whitelist, ops, bans, datapacks, and record previous image/version; checksum and verify readability/restorability. Handle collector drain/cursor; keep its journal outside the restored game-world snapshot, establish a new log generation on restore and document activation/gaps.
4. Apply selected pinned image/version and configuration, start single replica with public game still closed. Verify readiness, world load, native data, RCON and log parser behavior; restart stopped writers and reconcile approved teams. Confirm authorized connection path and whitelist before reopening.
5. Record release and backup reference, restore normal access and status. If any check fails, keep maintenance closed; fix forward or stop all game writers and restore the complete pre-upgrade world/data with previous pinned image/version. Confirm restoration and reconcile before reopening. `kubectl rollout undo` alone is not safe after world conversion. Do not silently discard post-upgrade gameplay; take snapshot and get owner approval if rollback loses changes.

Automate repeatable steps with explicit confirmations and safe stop points, not automatic upgrades on image startup or new releases. On-demand backups required even while scheduled backup system remains deferred.

## 8. Maintenance, restore and manual backups (0.3)

Durable integration mode is policy, not a pause barrier. For major maintenance close applicable traffic, stop relevant backend/bot/worker/CLI writers, gracefully drain bounded work, verify termination (host inspection if node unreachable; pod deletion/replica count not proof), inspect ambiguous submitted remote calls, perform operation, restart and reconcile before reopening. No generalized pause acknowledgement protocol. Use explicit owner mode/adoption commands and dry-run plan revalidation; no generalized approval service. Disable ordinary logins during controlled lease tests.

Restore DB: close game and website, stop writers, restore verified backup, assign fresh random generation, invalidate restored applied/observation fields, set integrations disabled/observe, delete all restored sessions, challenges, reset tokens and IP leases before reopening (restored revoked credentials must not silently revive); owner verifies restored identities and resets affected or uncertain passwords, rotates affected service secrets if needed. Clear/rebuild restored reconciliation jobs as fresh observation requests for the new generation; do not replay restored one-time whitelist-role tasks without explicit owner review. Rebuild leases from fresh logins under guard; provision new generation to agent during maintenance, restart and verify. Reinspect Minecraft and Discord, recover approved ownership IDs (no orphan deletion by absence), resolve unexpected access, coordinate collector checkpoint/replay/gaps, activate managed mode only after owner review. Never assume a restored backup is current external truth.

Before cutover implement manual DB/world backup commands, verified off-machine copies, private infrastructure and external resource inventory, separate secure pepper/secret backup, collector checkpoints where applicable; rehearse restoring to isolated environment. Document expected manual cadence (proposed weekly and before every destructive operation; owner may choose shorter) and data-loss window since last verified backup. No automated schedule/retention platform yet. Upgrade requires stopped-data backup, no competing world writer, pinned previous image/Java and restore verification. Guard health validates effective expected rules/hooks/priorities/port/IPv6 and established-flow policy, not just table/set presence; detection triggers closed game path if unsafe. Preserve SSH.
