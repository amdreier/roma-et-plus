# Operations and administration

[Design index](README.md) · [Infrastructure](infrastructure.md) · [Migration](migration.md)

## 1. Operational model

One owner with existing SSH and Kubernetes administration access. No app admin role or dashboard. Owner uses a CLI packaged with backend and authorized by restricted cluster exec access; calls the exact same domain services, with explicit operator authorization context not reachable from the web. No generic direct SQL editing, arbitrary RCON endpoint, or direct external edits for managed resources. CLI should evolve whenever a recurring manual operation is discovered. Privileged actions log operator context (trusted operator session/context, not an independently verified human identity), command, target IDs, outcome and correlation ID; never plaintext reset links in audit logs. CLI output containing one-time link is printed only to the invoking terminal, not stored in logs or JSON by default.

## 2. CLI contract (proposed)

`repctl` uses readable text by default, optional `--json` for nonsecret results, stable exit codes (0 success, 1 operational error, 2 invalid usage, 3 conflict/blocked, 4 uncertain result). Destructive commands require explicit confirmation or `--yes` with target and environment; bulk changes have dry-run. Validate production context/namespace, reject conflicting flags, report committed vs queued state separately. Domain CLI commands use backend DB credentials inside the trusted backend runtime, not owner-supplied arbitrary SQL. Integration-only inspection/adoption commands run in the worker runtime with its existing integration credentials and restricted metadata permissions; the backend is not given a Discord token merely to implement the CLI. Pause/drain the affected worker lane before changing resource ownership metadata. Exact syntax below guides implementation, not executable commands today.

| Command | Purpose / semantics |
|---|---|
| `user list`, `user inspect --username NAME` | Redacted account metadata, no hashes/tokens |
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
| `access reconcile` | Queue current lease snapshot; no direct arbitrary firewall commands |

Minimum initial CLI: user create/link/reset, nation create/member/leader, resource adoption, sync plan/request/status, outbox inspection/retry. Other safe owner operations implemented as needed before relevant feature/migration; exact command UI reviewed during coding. CLI dry-run runs in the worker runtime, uses the same planner in read-only mode and performs no external mutations. Resource adoption runs there too, only while the affected lane is paused, and records approved metadata after checking actual resources; domain mutations remain in backend services. Actual destructive Minecraft cleanup has explicit initial approval; owner can inspect plan and enable managed mode via private configuration. No arbitrary `--force` to bypass invariants.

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
| `make status`, `make smoke-test` | Inspect deployment and non-destructive checks |

Private infrastructure repo has host bootstrap, network/firewall configuration, cluster installation, ingress setup, preflight and verification scripts. All scripts check context/target, fail on missing inputs, avoid rewriting unrelated rules, make safe repeatable operations idempotent, and document actions not automatable (router, Discord permissions, secret provisioning). Keep deploy separate from migrations and destructive cleanup; explicit approval for each. No auto-production deploy on git push.

## 4. Health, logging and lifecycle

Use JSON structured logs to stdout/stderr, UTC timestamp, level, service, release, requestId/jobId, action, duration, safe error code, retries and revision. Do not dump environment, request body, headers, raw RCON output, password/token/link, private IP list or exception objects containing secrets. Log external failure with sanitized cause. CLI may deliberately show private lease data only to owner. Retention via container runtime/journald rotation; not a permanent audit store. No monitoring stack initially; optional metrics-server for resource inspection.

| Component | Liveness | Readiness / operational status |
|---|---|---|
| PHP | HTTP process serves minimal local probe | Template/API config valid; backend failures rendered as unavailable, no liveness dependency |
| Backend | Event loop/HTTP functioning | DB ping, compatible schema, valid startup config; external integrations do not gate readiness |
| Worker | Scheduler/event loop functioning | DB/schema reachable; per-lane backlog, last success/error separate |
| Bot | Process/Gateway loop functioning | Gateway ready, commands configured; backend outage reported without restart loop |
| Agent | HTTP process functioning | Guard/set present, valid config; applied revision/freshness separately |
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

Before cutover capture verified logical DB dump (including legacy data, securely stored), consistent stopped-world copy including whitelist/ops/bans/datapacks, relevant service configs, existing DNS/router/firewall rules, and Discord resource inventory. Store backup on separate accessible media/host; verify restore/readability and checksums. Existing server backup is useful but take a fresh pre-cutover snapshot. Document exact image versions, applied migrations and configuration version. Long-term scheduled backup/retention design deferred; do not conflate local PV with backup. If credentials exposed publicly rotate promptly; otherwise rotate legacy service tokens during controlled cutover and test new secrets before revoking old. No rollback should re-expose public RCON or revert to known unsafe secret practices.
