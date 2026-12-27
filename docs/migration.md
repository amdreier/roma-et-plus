# Implementation and migration plan

[Design index](README.md) · [Testing](testing.md) · [Operations](operations.md)

**Status:** Reviewed baseline for phased implementation; no production actions authorized. Clean replacement with selective seeding. Downtime acceptable. Keep meaningful Minecraft world and approved external resources, not arbitrary legacy accounts. Each phase has a stop point and acceptance check; implement one phase at a time after approval.

## 1. Sequence and deliverables

| Phase | Work | Exit criteria |
|---|---|---|
| 0 — Review | Agree docs, resolve design defaults, create REP repo, record ADRs | Owner approval; open gates explicitly listed |
| 1 — Foundation | npm workspace, TS/PHP skeleton, config, trace-aware logging, unversioned contracts/version headers, error types, mock interfaces, Compose, CI | Local startup, lint/typecheck/build, no secrets |
| 1A — Feasibility | Disposable Minecraft, Discord and isolated Linux nftables experiments; see [runbook](implementation/phase-01a.md) | Resolve schema/auth-affecting assumptions or explicitly defer/narrow unsupported features; no production changes |
| 2 — Database | Initial SQL migration, migration runner, pool/transactions, fixtures, login metadata/history schema, invariants/mutex, CLI scaffold with offline help | Fresh MySQL integration tests, repeated setup safe, no legacy import |
| 3 — Authentication | Fresh peppered passwords, login metadata, sessions, CSRF, registration, guest flow, recovery/setup tokens, lease transaction | Backend auth concurrency and mock recovery tests; operator setup link; browser/real delivery gates later |
| 4 — Domain and API | Nation CRUD/leadership/requests/open acceptance, identity link/unlink, state constraints, private unversioned HTTP contracts and header checks | All domain tests, API authorization, no SQL in PHP |
| 5 — PHP frontend | Inventory legacy-to-new feature parity first; port existing pages and content, shared templates/API client, guest selection, status/error presentation and bounded firewall confirmation polling | Existing appearance/content preserved; full browser flows in mock environment |
| 6 — Worker and adapters | Queue/revision protocol, independent lanes, mock then real RCON/Discord, archive, provisioning intent, fast outbox polling, periodic sync, Minecraft log-ingestion feasibility proof | Failure-injection tests, real protocol gates in test guild/world |
| 7 — Bot and CLI | Existing commands, guild/role enforcement, CLI seeding, sync/adoption/blocked work | Command tests, no Administrator in test guild, owner recovery/seed workflows |
| 8 — Agent and networking proof | Dedicated guard and timeout set, private agent, real source-IP and reboot/expiry tests in isolated environment | G-IP/G-SSH methodology proven; no production exposure changes yet |
| 9 — Containers and manifests | Pin images, nonroot workloads, local PVs, probes, policies, Kustomize, release build, controlled game upgrade script and backup/rollback rehearsal | Compose smoke, manifest validation, staging rollout, documented configuration |
| 10 — Shared infrastructure | Private infra repo, safe host bootstrap, K3s node setup, staging ingress, portfolio container/route compatibility, router/DNS plan | Management access intact; cluster connectivity; G-SSH/G-TLS staging checks |
| 11 — Final data/permissions | Inventory and owner approve seed, resources, world/whitelist, Discord permission changes, credentials and backup | Verified backup and approved plan; no destructive action before approval |
| 12 — Controlled cutover | Stop legacy writers; protect game port; fresh DB, seed, migrate world, deploy, adopt/reconcile, route traffic | All production gates and acceptance; no unsafe management exposure |
| 13 — Stabilization | Monitor logs and performance, fix issues, document actual configuration/release, archive old code | Owner accepts; old files retained for rollback until explicitly retired |

Phases 3–7 may be split into smaller commits; tests and documentation accompany each. We do not need Kubernetes for the initial backend build. Real firewall integration tests may need a disposable Linux VM rather than default Docker Compose. Host infrastructure can be developed in parallel, but production installation is gated by management access and port conflicts. Do not use production Discord bot credentials or world during tests.

## 2. Pre-cutover checklist

- Confirm exact versions and release image digests; all CI checks green; dry-run rendered manifests; no uncommitted config required.
- Record existing host/service startup methods, firewall rules, router forwarding, DNS, certificate and ddclient settings privately. Identify every legacy writer (PHP, Node auth/API, bot runner, firewall service, Minecraft scripts).
- Keep Wi-Fi failover and public SSH forwarding; verify second SSH session and timed rollback. Schedule physical access if needed. Do not change VLAN/VPN routing in this migration.
- Confirm private RCON connectivity from intended services; remove obsolete public RCON forwarding on both routers and test externally. Preserve SSH. Close public agent port if any.
- Take fresh full DB backup and consistent world/server data backup; capture legacy configs, DNS/router/firewall state and Discord role/channel inventory. Verify readable restore on separate storage. Keep legacy files untouched. No production tokens or hashes in Git/chat.
- Owner supplies selected seed users, verified identities, nation leadership/member assignments, colors, invite policy and resources to preserve. Intended names UPSR, Norwich, UIHR. Determine actual UIHR team identity; do not rely on duplicate display labels.
- Confirm approved destructive plan for all Minecraft teams and explicitly mapped Discord resources only. Decide which old Discord channels to adopt/archive; unrelated resources remain untouched.
- Provision new scoped secrets, rotate old service credentials as coordinated; generate and securely back up fresh password pepper; no legacy pepper compatibility. Remove Administrator from production bot only once target permissions and hierarchy validated in test guild and rollback understood.
- Freeze changes to gameplay and website for maintenance; publish downtime notice if useful. Disable automatic legacy restarts before stopping services.

## 3. Cutover order

1. Verify backups and recovery access; declare maintenance. Stop legacy website mutations, bot runner, internal/API services and old firewall writer. Gracefully stop Minecraft and take final consistent world snapshot. Disable legacy auto-start, not delete files. Confirm no legacy writers remain. Keep portfolio available as practical.
2. Close Minecraft public forwarding temporarily or ensure static deny guard installed and independently tested before game listener starts. Remove historical dynamic IP rules only after replacement guard validated; do not remove unrelated SSH rules. Keep public RCON closed.
3. Bootstrap pinned K3s on wired Web then Minecraft, explicitly set interfaces, node names, encryption, node labels, private communication, storage and host firewall. If already staged, validate. Avoid 80/443 port conflicts: reserve Traefik placement on Web, stage alternate listener or disable legacy Apache only at controlled switch. Confirm both remote SSH paths and local PV directories.
4. Create namespace, private policies, scoped secrets and retained volumes. Start fresh MySQL StatefulSet; run exclusive migration Job; verify schema and seeded mutex/target rows. Do not import legacy accounts or leases. Deploy backend and CLI; seed pending users and approved identities/nations using service operations. Seed mode suppresses destructive external operations until explicit approval. Create setup links only when ready to distribute.
5. Copy approved Minecraft world/config into new volume, correct ownership, pin exact version, start host-network candidate with private RCON. Keep game public closed. Test world/whitelist/ops/bans and graceful restart. No automatic upgrade. Enable log collector only if feasibility gate passed; start at explicit cursor, no historical import. Start firewall agent under static guard, empty set initially; verify private authenticated snapshot and expiry.
6. Set integrations to observe (no writes); keep ordinary traffic closed. Stop conflicting worker/bot/backend processes and verify termination. Run one-shot worker-side CLI to adopt approved Discord IDs and inspect initial Minecraft all-team cleanup; revalidate actual and desired plan. Owner approves, set managed mode for approved services, restart processes with restricted permissions and check applied revisions and actual roles/teams. Keep firewall disabled/empty until controlled authorization testing (managed mode enabled only with guard verified and ordinary logins closed). Stop if ambiguous ownership or invalid names. Archive approved old channels using correct IDs only. Do not assume undo for Discord deletion.
7. Deploy PHP, portfolio (if migrating), ingress; stage TLS and route tests. Activate DNS-only REP and dedicated game record/SRV, ddclient config, Cloudflare portfolio settings. Switch 80/443 to ingress after known-good path. Test both sites, original URLs and certificate trust; preserve portfolio route behavior. Do not retire old Apache/Certbot until replacement verified.
8. Keep ordinary website logins and gameplay closed. Independently validate static guard with empty set and private tests, then enable public 25565 forwarding under guard protection. From unauthorized external network prove denial. Allow only controlled test login/lease; verify original hostname, ordinary non-operator whitelist enforcement, expiry, failure/restart, IPv6 denial, RCON/agent privacy and SSH. Reopen normal access only after G-IP/G-SSH and remaining acceptance checks pass. If guard fails close forwarding/stop game before repair.
9. Reopen website/announce service. Distribute setup links privately. Record release/migrations, logs and known issues. Monitor node resources and sync status. Keep old backup/config until owner accepts stable operation. Archive old repositories/services after recovery window, not immediately.

## 4. Rollback and stop conditions

Stop or pause if management access threatened, guard missing, source IP untrustworthy, backup unreadable, schema mismatch, world load error, unintended Discord ownership or destructive plan, TLS/portfolio regressions, or core acceptance fails. Prefer forward fix with service held closed if rollback would reintroduce unsafe state. Before public opening, stop new writers and switch back to known legacy web configuration if necessary, leaving public RCON closed and firewall safe. Restore old DB/world from verified backups only with all writers stopped and explicit owner approval. Do not blindly restore obsolete secrets or untrusted historical IP authorization.

After new writes begin, reverting to legacy DB/world snapshot loses changes. Freeze writes, take new backup and ask owner to choose roll-forward or accept specific data loss. No automated reverse migration promised. Discord message deletion cannot be undone from DB backup, so preserve/archive nonempty channels and use explicit approval for deletion. New Discord roles/teams may require compensating cleanup using known IDs; inventory old/new resources and do not guess. Kubernetes image rollback alone is insufficient after incompatible schema changes. Roll back compatible application manifests only with compatible schema; otherwise restore separate snapshot or roll forward. Preserve SSH/host recovery independently of application rollback.

## 5. Post-migration backlog

Automated off-machine backups and restore drills, VPN-only SSH migration with VLAN review, state and extra leadership features, additional administration web UI, optional manual network authorize/revoke, email recovery, frontend redesign, and monitoring expansion only as justified. Close out documentation and credential rotation before calling initial migration complete. Keep minimal stack and revise ADRs if actual implementation differs from this draft.

## 6. Revision 0.2 implementation gates

Phase 1 established shared trace context, CLI help scaffold and internal contract headers; Phase 1A tests schema-affecting protocol assumptions. Phase 2 creates the fresh history table even if collection is deferred; phase 3 validates pepper and atomic login metadata; phase 6 proves vanilla log capture and enables it only if reliable enough; phase 8 validates fast login-to-firewall confirmation and failure behavior; phase 9 rehearses on-demand backup and game upgrade/rollback with a disposable world. Document measured outcomes. No IP-history retention job. Production upgrade automation is part of the initial operations deliverable, not the deferred scheduled backup system.

## 7. Review checkpoints and phase dependencies

Phase 1 completed (owner-reported local/CI success). Phase 1A is complete for schema-affecting feasibility; see [results](implementation/phase-01a-results.md). No additional schema table is required by the experiments; later real adapter and infrastructure gates remain mandatory. Browser/CSRF actual behavior gated in Phase 5, real Discord/Minecraft delivery and reconcilers in Phase 6, effective host firewall in Phase 8/12. Before frontend work inventory legacy pages, routes, forms, actions, auth/guest, slash options, nation actions, portfolio URLs; mark preserved/replaced/deliberate omissions.

Cutover checkpoints: reversible staging; legacy writer termination; fresh DB/seed; external modifications; irreversible Discord deletion; admission of new production writes/gameplay. Delay unnecessary deletions until late; archive uncertain channels. After production writes start, rollback may lose data; owner must approve after preserving current snapshot. Manual off-machine backups, separate secret recovery and restore rehearsal before cutover. No schedule automation required. For incompatible releases stop affected clients/writers and verify actual termination; migration lock alone is not a workload barrier.
