# Review register and references

[Design index](README.md)

## 1. Decisions inherited from owner discussions

The agreed principles and requirements are summarized in [requirements](requirements.md). Important superseding decisions: fresh database with selective seed, no legacy password compatibility, downtime unrestricted, separate bot/worker processes, 24-hour sessions, 30-day renewable network leases, open nations automatically accept outstanding requests, canonical identifier plus optional display name, archive nonempty Discord text channels, REP owns all Minecraft teams after approved initial cleanup, native whitelist authoritative, retain public SSH/Wi-Fi during migration, owner CLI rather than admin dashboard, separate portfolio and private shared infrastructure, Markdown docs in REP. No production changes have been performed.

## 2. Reviewed design defaults

The owner accepted the v0.1 design subject to the amendments incorporated in revision 0.2. These defaults are the implementation baseline; technical gates remain open and refinements may be reviewed during implementation.

| ID | Choice | Reason / alternative |
|---|---|---|
| D1 | Lowercase identifier `[a-z0-9_-]{1,32}`, immutable v1; display name up to 80 chars, mutable | Conservative cross-platform subset; avoids canonical rename and case issues. Validate actual limits. |
| D2 | Separate external account tables; membership columns on users, leader on nation/state | Simple one-to-one uniqueness and one-nation membership; no generic RBAC/membership engine. |
| D3 | Single MySQL membership mutex for domain changes | Low traffic, easier correctness than fine-grained lock ordering; can replace if contention measured. |
| D4 | Full per-service reconciliation with durable outbox/revisions and independent single-concurrency lanes | Small data set; avoids replaying stale commands; no broker. |
| D5 | Durable Discord provisioning intents; block uncertain create | Discord create not idempotent; prefer operator resolution to accidental duplicate/misowned resources. |
| D6 | Scrypt versioned parameters with new HMAC-SHA256 pepper (no legacy compatibility); 15-char min password, 15-min tokens; bounded process rate limits | Fresh accounts; defense in depth, explicit key lifecycle. In-process limits reset on restart; use durable limits if abuse warrants. |
| D7 | MC link confirmation requires same authenticated website account; reset link via exact online verified UUID if secrecy gate passes, generic response | Protects both sides of identity association; no expired-lease bypass. |
| D8 | Single current reset token per user; bind both versions and invalidate per security policy | Prevents old external identity recovering changed account; simple token lifecycle. |
| D9 | Backend private, PHP service credentials + opaque user token; bot separate scope; CLI exec | Keeps public surface limited. |
| D10 | IPv4-only initial REP lease path; reject private/reserved IP, login may succeed without valid lease | All players external and same public IPv4 game path; do not authorize guessed IPv4. |
| D11 | Host-network game + scoped agent candidate; static early host guard | Preserves packet source and simplifies filtering; NET_ADMIN is broad, host helper fallback. |
| D12 | One Traefik instance, persistent ACME, DNS-01 preference; ServiceLB Web-only | Minimal TLS stack; actual source preservation must pass tests. |
| D13 | Archive admin-only, unknown message/thread history archived | Preserve data and prevent unintended access. |
| D14 | No automatic adoption by name; selective seed/adopt IDs; 30-day completed outbox retention | Clean cutover, retained historical resource ownership. |
| D15 | CLI minimal subset first, expand through shared services; operator audit logs not tamper-proof | No admin web app or audit platform. |
| D16 | Signup redirects to login; no automatic lease on signup; 24-hour sessions hard expiry | Maintains explicit successful login authorization. |
| D17 | Full worker sync every 5 min, firewall every 60s, due-job polling 500–1000ms, retry caps and resource budgets provisional | Tunable starting points, avoid high traffic. |
| D18 | Website last-login timestamp/count; native Minecraft log ingestion conditional; no automatic IP history expiry | UUID-based history independent of account association, owner-only. |
| D19 | Commander.js with offline nested help | Discoverable CLI. |
| D20 | W3C traceparent, request IDs, originating trace on outbox and execution trace per pass | Correlate coalesced/retried operations without tracing infrastructure. |
| D21 | Unversioned routes with API contract and release headers | Coordinated private clients; no path version churn. |
| D22 | Fast firewall polling, bounded 2s postcommit confirmation wait, pending status fallback | Best effort; explicit wake-up only if measured need. |
| D23 | Manual initiation, automated pinned game upgrade with on-demand backup and data rollback | Predictable restarts, avoid irreversible world upgrades without backup. |

## 3. Validation register

| Gate | Unknown / risk | Resolve when |
|---|---|---|
| V1 | Exact Minecraft server version and image support; team/UUID/member syntax and RCON text parsing | Phase 1A basic pass/narrowed; Phase 6 adapter/container production validation later |
| V2 | Discord REST member enumeration, permissions, resource creation intent evidence, color/normalization, archive access | Phase 1A read/write test guild pass; Phase 6 category/thread, lost-response and production-like validation later |
| V3 | Original IP through router/K3s/Traefik; no spoof or IPv6/alternate path bypass | Infrastructure test, before public exposure |
| V4 | nftables/UFW/K3s chain interactions, boot ordering, NET_ADMIN trade-off and agent transport | Agent/host network phase; fallback host helper |
| V5 | SSH Wi-Fi fallback actually reachable under Ethernet loss; management lockout rollback | Before host configuration |
| V6 | DDNS redundant updates, exact warnings, certificate renewal and portfolio `/node` behavior | Infra/ingress phase |
| V7 | Exact production seed, approved Minecraft cleanup, Discord IDs and archive candidates | Pre-cutover |
| V8 | Password hashing benchmark, memory/CPU allocations and game save timing | Performance tests |
| V9 | Minecraft private link delivery/URL fragments and server log leakage | Phase 1A exact delivery and successful-path canary pass; Phase 6 actual credential URL/error-path tests later |
| V10 | Selected Node/MySQL/K3s/image/library versions, licenses and compatible migrations | Foundation and image pinning |
| V11 | Exact command options/permission configuration and frontend behavior retained from legacy | Bot/PHP implementation |
| V12 | Private network agent TLS feasibility, actual pod/host source restrictions | Infrastructure phase |
| V13 | Native log UUID/IP correlation, rotation/cursor durability and gap behavior | Phase 1A basic correlation pass; Phase 6 robustness gates; defer if unreliable |
| V14 | Upgrade script, target-version compatibility and complete stopped-world rollback | Container/operations rehearsal |

No further environment collection or design preference discussion is required before starting implementation. These are implementation/deployment gates, not reasons to delay reviewing the design.

## 4. Reference basis

Project-specific requirements and environment observations derive from the owner's design questionnaire responses, uploaded legacy PHP/Node/Discord code and schema, environment inventory and final routing/storage/DDNS/Discord permission outputs. Earlier proposed legacy hash preservation is superseded by the owner's clean-slate decision. Hardware and network details are observations, not verified live infrastructure. Public repository references: [portfolio and legacy site](https://github.com/amdreier/amdreier-dot-com), [legacy Discord bot](https://github.com/amdreier/Discord-Bot-Minecraft-Whitelist). No source code imported in this deliverable.

External technical references consulted for design (use the documentation matching the pinned implementation version):

- [MySQL locking reads and SKIP LOCKED](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html)
- [MySQL isolation levels](https://dev.mysql.com/doc/refman/8.0/en/innodb-transaction-isolation-levels.html)
- [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [K3s installation requirements](https://docs.k3s.io/installation/requirements)
- [K3s basic networking options](https://docs.k3s.io/installation/network-options/)
- [K3s networking services and ServiceLB selection](https://docs.k3s.io/networking/networking-services)
- [Kubernetes persistent volumes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)
- [Traefik forwarded header trust](https://doc.traefik.io/traefik/v3.6/reference/install-configuration/entrypoints/)
- [Traefik ACME persistence](https://doc.traefik.io/traefik/v3.4/https/acme/)
- [nftables sets and timeouts](https://wiki.nftables.org/wiki-nftables/index.php/Sets)
- [nftables chain semantics](https://wiki.nftables.org/wiki-nftables/index.php/Configuring_chains)
- [Ubuntu nftables guidance](https://documentation.ubuntu.com/security/security-features/network/firewall/nftables/)
- [Minecraft server Docker image properties](https://docker-minecraft-server.readthedocs.io/en/latest/configuration/server-properties/)
- [Discord role and permission model](https://support.discord.com/hc/en-us/articles/214836687-Discord-Roles-and-Permissions)

## 5. Limits of this deliverable

This is a reviewed design baseline, not runnable code, SQL migration, Kubernetes manifest set, validated firewall policy, or tested production deployment. Exact dependency versions, DDL, payload schemas and manifests will be implemented and validated phase-by-phase. The logical schema and API tables specify the intended contract; implementation can refine details with owner review. No live DB, game server, Discord API or router was accessed or changed for this deliverable. Revision 0.2 amended the original Markdown files, not executable implementation. Public-safe documentation omits private addresses, interfaces, SSH ports and production resource IDs; private inventory will be retained separately. The proposed firewall and RCON handling are explicitly gated because actual packet flow and command output cannot be established from configuration alone.


Additional implementation references: [Commander.js](https://github.com/tj/commander.js), [W3C Trace Context](https://www.w3.org/TR/trace-context/), [Node AsyncLocalStorage](https://nodejs.org/api/async_context.html), [Minecraft image documentation](https://docker-minecraft-server.readthedocs.io/), [Kubernetes StatefulSet updates](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/). Validate exact versions during implementation.

## 6. Final independent review disposition (0.3)

Accepted as design requirements: external eventual permission contract, coherent convergence and exact claimed outbox IDs, no observation revision increment, single identity revision plus auth_version and unified invalidation, agent instance-bound serialized snapshots, explicit generation reset, capacity-safe admission, conservative clock assumptions, preventive guard lifecycle, same-connection migration lock, restricted worker projections, prepared/attempted Discord intent, conservative thread-aware archive, restored ownership inspection, controlled test admission. See corresponding normative documents; these supersede older draft defaults.

Owner decisions: manage Minecraft core properties and preserve others; manual backups/off-machine restore rehearsal before cutover, scheduled automation later; introduce Phase 1A. Ordinary Discord challenge survives logout until expiry/cancel or credential/identity change; Minecraft confirmation needs current same-user session. Host boot ID diagnostic only; initial cap 4096 active IPv4 addresses and 120s observation freshness are provisional tested defaults. Retain per-lane retry eligibility, reuse resource/intent records; no generic failure framework unless needed. Prefer verified process shutdown to durable distributed pause/drain. No per-resource version vectors, online migrations, distributed fencing, custom plugin solely for history, backup platform or HA. Conservative archive acceptable when complete thread inspection impractical; delete only demonstrably empty.

Early gates: [Phase 1A](implementation/phase-01a.md) tests exact UUID target and credential secrecy separately, actual scoreboard persisted identity/name reuse, whitelist identity readback/non-op behavior, RCON outputs, native login correlation, Discord permissions/intent/threads and isolated nftables atomicity/timeouts. Additional mapping metadata conditional on experiments. Optional unsupported feature may be explicitly deferred; no insecure approximation. No audit of Phase 1 code or experimental result claimed by review. No further general review cycle; document targeted changes from experiments.

## Phase 1A closeout

See [experimental results](implementation/phase-01a-results.md). Retain UUID account identity and history; exact-player execution supports private links and online team assignment; persistent scoreboard entries are names, so external team membership remains eventually consistent and not a privileged authorization boundary. Native whitelist is UUID-based but RCON readback is name-based. Discord basic mutation and audit evidence passed; conservative archives on uncertain thread history remain. No schema expansion justified by the experiments.
