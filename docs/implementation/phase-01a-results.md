# Phase 1A — External integration feasibility results

Status: **complete for schema-affecting feasibility; Phase 2 may proceed.** Design baseline: v0.3 with this evidence-driven closeout. The owner ran disposable experiments on December 23–26, 2026 and supplied transcripts, an exported test-world archive, and manual client observations. Phase 1 local and GitHub checks previously passed (owner reported). No production changes, full adapter implementation, or production acceptance are claimed. This record intentionally excludes actual player names, UUIDs, IP addresses, Discord snowflakes, credentials, raw logs and world data.

## Environment

- Vanilla Minecraft Java 26.3, itzg java25 image, online mode, native whitelist and RCON enabled; disposable persistent world and loopback-only published game port. Two image build revisions appeared in the earlier transcript; select and record the precise tested image digest for subsequent adapter and deployment validation.
- Separate Discord test application and disposable guild with an ordinary non-administrator human test member. Guild Members privileged intent enabled. Bot had no Administrator permission; effective guild permissions included the permissions required by the mutation probe.
- nftables 1.1.6 on Linux 7.0.14-linuxkit in an isolated network namespace in Docker Desktop. The original interface check was relaxed locally because the kernel created default tunnel interfaces. The namespace identity check remained the intended safety boundary; restore a restrictive inactive-interface/address/route check in the experimental utility rather than running arbitrary firewall tests on the host. Host kernel and actual K3s/UFW interactions remain untested.

## Gate results

| Gate | Observed evidence | Outcome | Contract / schema implication |
|---|---|---|---|
| MC-ID | `list uuids` returned names and authenticated UUIDs. Bare UUID `tellraw` rejected. UUID execution context with player guard and `tellraw @s` worked for both authenticated clients; owner confirmed intended-recipient-only delivery, offline non-delivery and clickable URL behavior. Reconnect behavior confirmed by owner. | Pass for lab exact-recipient delivery | Retain UUID identity, linking and recovery designs; no name fallback. Actual credentials and URL handling independently gated before production. |
| MC-SECRET | Unique synthetic URL canary sent through the exact-player command; no matching output in container logs or latest server log search (the latter returned nonzero/Compose diagnostic, consistent with no match). Earlier exported rotated logs also lacked previous synthetic markers. Invalid command responses can echo command arguments. | Pass for observed successful path; error-path and full trust boundary still gated | Do not log raw command/response, token URL or credentials. Check current/rotated logs, stdout/stderr, RCON errors, adapter tracing and collector files with the actual production-form synthetic token flows. Never infer secrecy from silence alone. |
| MC-TEAM | Online bare UUID join resolves to username; offline bare UUID join can create literal UUID score-holder, which can coexist with name. Static inspection of supplied server classes confirms string score-holder/name storage. Follow-up UUID-constrained `team join ... @s` added online player's username; offline attempt left target team empty and original membership intact. Saved scoreboard confirmed retained team properties. | Narrow; safe online projection demonstrated | UUID authoritative in REP, username projection in vanilla; eventual repair only, not an authorization boundary. Preserve existing unambiguous still-desired offline entries; defer uncertain new grants. No extra mapping table initially. |
| MC-WL | Native whitelist persists UUID/name pairs matching authenticated observations; ops file empty at capture. RCON name add/list/remove and already-listed response observed, bare UUID add rejected. Non-whitelisted attempts rejected. | Narrow | Native UUID whitelist authoritative; RCON text alone proves name-level observation. Prefer narrow read-only native file observation for identity-level readback; never modify file directly or replicate whitelist in MySQL. |
| MC-RCON | Representative team and whitelist success/failure/no-change responses, empty tellraw feedback and offline no-op. Parser errors can echo input. | Narrow | Command-specific parsing and readback, never equate transport success/empty output with confirmed delivery. Multipart/truncation, lost response, deadlines and safe retries in Phase 6. |
| MC-LOG | Current plus five compressed logs: 16 UUID authentication records, 13 successful login records, 13 join records; overlapping different-player attempts, rejected attempts, reconnect and restart observed. Docker bridge addresses are not verified external IPs. | Pass basic feasibility | Retain independent UUID/IP history without automatic retention; correlate server-origin records conservatively, skip ambiguous events. Production enablement conditional on parser/checkpoint/restore tests and correct source IP. |
| DC-PERM | Read-only probe succeeded after enabling member intent; two members over three requests, two roles, four channels, audit read. Mutation probe created/read role and private text/voice channels, sent/read synthetic message, granted/revoked role, replaced archive overwrites, and removed created resources. Owner confirmed ordinary-member visibility checks. | Pass basic read/write feasibility | Guild Members intent, role hierarchy, required permissions and explicit owned IDs. Effective access validated in simple test context, not arbitrary production categories or threads. |
| DC-INTENT | Nonce-marked create operations had audit evidence for exact role/channel IDs; actor, reason, action and target matched. Cleanup returned success for both channels and role. | Pass basic evidence feasibility | Keep durable prepared/attempted intent; recover only unique trustworthy evidence. Test actual lost-response/crash and library retry behavior; do not infer exactly-once creation or automatic ownership from name. |
| NFT-SET | Empty guard denied new IPv4/IPv6, authorized source only, rejected batch preserved prior state, complete replacement removed old source, expiry blocked new flows while established connection survived, 4096 entries fit. | Pass isolated kernel feasibility | Retain atomic snapshots, concurrency-safe capacity and kernel expiry. Serialization, byte budget, clock/boot/suspend and host integration remain later gates. |

## Minecraft adapter contract

Use a validated canonical UUID, validated team identifier and JSON serialization for text components. Commands below are conceptual placeholders, not executable with literal angle-bracket values. Run on the pinned authenticated online-mode server only.

```mcfunction
execute as <uuid> if entity @s[type=minecraft:player] run tellraw @s <serialized-component>
execute as <uuid> if entity @s[type=minecraft:player] run team join <team> @s
```

For the synthetic link, the tested text component uses `click_event` with `action: open_url` and `url`. Empty RCON feedback does not establish actual client receipt; an accepted private delivery attempt must not be reported as verified receipt. Offline target means no fallback and no delivery; team readback must establish actual membership. A message delivered after DB invalidation is not a valid credential. Production recovery and linking remain independently subject to real URL/secrecy gates.

Persisted scoreboard entries are names, not UUIDs. Do not use a bare UUID for offline team join/leave. Use authenticated live observations to refresh cached names; stale cached names are not proof of identity. Resolve conflicts and remove stale entries by actual score-holder identity with readback; if removal cannot be safely addressed, report unresolved. An offline player can retain an already-desired unambiguous prior entry; new ambiguous offline assignments wait for trustworthy observation. Username reuse can temporarily inherit stale gameplay membership, which is why teams cannot protect sensitive resources. No additional table is required solely for this limitation.

Native whitelist remains distinct from scoreboard membership. A read-only native whitelist observation can establish persisted UUID/name evidence when verified current; a name-only RCON response cannot establish that stronger identity claim. No second whitelist authority or write access for an observer.

## Discord adapter contract

The mutation script verified the following effective guild-level permissions before proceeding: Manage Roles, Manage Channels, View Channel, Send Messages, Read Message History, Connect, View Audit Log, without Administrator. This is a tested sufficient subset of the bot's effective permissions, not proof that each permission is necessary or that no other permission contributed. Earlier OAuth permissions also requested Manage Guild, Manage Messages and Manage Threads; these are not justified merely by the probe. Final least-privilege matrix, role hierarchy and category/channel overrides must be verified in Phase 6. Keep Guild Members privileged intent for full enumeration.

Manual observation before grant, after grant, after archive and after revoke matched intended channel visibility per owner confirmation. Exact creation IDs were present in audit evidence, but no real lost response, process crash or ambiguous audit search was injected. Simulate recovery without trusting the returned ID during implementation. Active/archived/private thread enumeration was not tested. Keep the agreed rule: archive when retained history or relevant threads cannot be conclusively excluded, and verify all effective permissions in production-like category configurations.

## Phase 2 implications

- Keep `minecraft_accounts.uuid` unique and cached username indexed but nonunique; preserve the existing verified/observed timestamps. No additional scoreboard table or whitelist replica needed.
- Keep `minecraft_logins` UUID-based with event deduplication, IP and UTC time, owner-only and no automatic retention; linking remains a query-time association. Collector can be disabled without changing schema.
- Keep existing identity/auth revisions, challenge and recovery-token design; no need for username-based credentials or new plugin dependency.
- Keep Discord resource ID and prepared/attempted intent schema; no new generalized failure or audit infrastructure.
- Keep firewall generation/instance-bound protocol and 4096 distinct-active-address admission limit, subject to request-size and real-host validation.

## Remaining implementation and deployment gates

| Phase | Required validation |
|---|---|
| 2 | MySQL constraints, restricted worker views/grants, exact time handling, concurrent lease admission and complete snapshot size contract. |
| 3/5 | Token invalidation, auth/recovery races, generic responses, actual browser/fragment/POST behavior. Mock results are not real delivery proof. |
| 6 | Exact-recipient delivery and actual-form canary/error-path redaction, non-op whitelist UUID readback or explicit narrower contract, RCON framing and ambiguity, scoreboard rename/conflicting caches/stale removal, Discord role hierarchy/threads/effective archive and attempted-create recovery, collector duplicate/ambiguous events, rotation/restore and replay. |
| 8/10/12 | Agent serialization and stale-instance rejection, clocks/suspend/boot, actual host guard and source IP, UFW/K3s and SSH preservation, external deny/controlled allow before public reopening. |
| 9 | Pinned image/game/Java compatibility, save and stop verification including startup interruption, consistent backup and restoration before upgrade. |

An earlier startup interruption caused an RCON stop failure and forced termination; later stops saved worlds and exited normally. Do not consider a forced kill a verified graceful shutdown or take an upgrade backup under a falsely claimed consistent save.

## Completion

All schema-affecting integration uncertainties are resolved sufficiently to implement Phase 2. Unsupported strong vanilla scoreboard UUID persistence is explicitly narrowed; optional login ingestion remains conditional on robustness, and private linking/recovery on deployment-specific secrecy. No further broad review or preliminary external experiment is required. Retain sanitized results and experimental scripts only; do not commit raw output, test world, tokens or private IDs. Inspect disposable guild for the test marker and remove any residual synthetic resource, stop/remove the disposable Minecraft lab when no longer needed, and revoke or rotate disposable credentials. These cleanup and repository validation actions are owner-side tasks, not asserted as completed here.
