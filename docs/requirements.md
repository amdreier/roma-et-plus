# Requirements and scope

[Design index](README.md) · [Architecture](architecture.md) · [Testing](testing.md)

## 1. Objective

Build a dependable, understandable and well-documented personal Minecraft community-management system. Optimize for correctness, reliability, resilience, easy modification, and reproducible deployment rather than scale or a reusable multi-tenant product. A substantial rewrite and any reasonable maintenance window are acceptable. Preserve the Minecraft world and valuable selected resources, not arbitrary legacy database rows. This is a small, single-owner deployment.

## 2. Functional requirements

| ID | Required behavior |
|---|---|
| AUTH-01 | Open website registration; unique website username; password authentication; secure server-side sessions with a hard maximum lifetime of 24 hours. No email or external OAuth provider initially. |
| AUTH-02 | Initial unauthenticated visit presents login with Continue as Guest. Guests may see public pages and nation rosters, including website, Minecraft and Discord names; they have no account or mutation privileges. A guest preference is not authentication. |
| AUTH-03 | Logout revokes the current session, not network access. Password reset revokes all sessions. An operator may issue a one-use setup/reset link without learning a password. |
| AUTH-05 | Record UTC last successful website login and successful login count atomically with session issuance; no increment on session reuse or failed login. New passwords use a fresh secret pepper. |
| LINK-01 | Linking either external account is optional. One website account may have at most one Minecraft and one Discord account; each external identity may belong to at most one website account. Reject conflicting claims, never silently transfer identities. |
| LINK-02 | Link by private proof of control (Minecraft exact-recipient and acceptable credential secrecy gates required): Discord slash command with token, or a private Minecraft link to an authenticated online player. Relinking is explicit (unlink first), unrestricted by cooldown other than abuse limits. Unlinking queues removal of old managed memberships and invalidates outstanding identity-dependent reset/link tokens. |
| AUTH-04 | Self-service password recovery via the linked Discord identity; Minecraft recovery remains intended but conditional on exact-recipient delivery and credential secrecy gates. Minecraft delivery requires the player online; expired network access is not bypassed. Discord or owner CLI is the fallback. No linked identity means operator-assisted recovery only. |
| NAT-01 | Each user belongs to at most one nation. Every nation has exactly one leader, who is a member. A leader cannot leave/be kicked without first transferring leadership or deleting the nation. Unaffiliated users may create or join a nation. |
| NAT-02 | Open nations permit direct join. Invite-only nations accept one outstanding request per unaffiliated user; a new request replaces the old. Users may cancel; the target leader may accept or reject. Acceptance rechecks eligibility. Joining/creating clears requests. |
| NAT-03 | Opening an invite-only nation accepts all still-eligible pending applicants and clears its requests atomically. An open nation never has pending requests. Closing a nation does not remove existing members. |
| NAT-04 | A canonical machine identifier unifies naming across systems; display name is optional and defaults to the identifier. IDs are stable; external resources are addressed by their real identifiers. Display name and color may be changed by the leader; canonical identifier is immutable in the initial release. |
| NAT-05 | Leader can transfer leadership, kick non-leaders, and delete nation with confirmation. Deletion removes memberships, requests, and state affiliations; external cleanup is durable. |
| NAT-06 | Discord nation resources: one role, one private text channel, one voice channel. All nation members have the same channel permissions. Archive text channels with retained messages or threads (or if unsure); delete only confirmed empty text channels, voice channels and roles. Archives are administrator-only, with unique historical names. Never modify unrelated resources. |
| NAT-07 | MySQL controls the existence, identifier, display name, color and membership of all Minecraft teams. Preserve unmanaged gameplay properties on retained teams; newly created teams use documented vanilla defaults. Recreating a team does not inherit old properties. Initial intended nations: UPSR, Norwich, UIHR; exact seed contents supplied later. Whitelist, operators, bans, and world gameplay remain Minecraft-owned. |
| STATE-01 | Schema supports states inside nations; state membership optional, same-nation constraint; a state leader, if present, belongs to that state. Leaving nation clears state membership and state leadership. No user-facing state management or additional nation leadership yet. |
| NET-01 | Native Minecraft whitelist and IP-based game-port protection both remain. Successful website login grants/renews a 30-day lease for the verified source IPv4 when capacity allows; login succeeds independently of lease admission. A shared public address remains eligible while any lease is active. No historical IP allowlist import. |
| NET-02 | Network authorization is independent of the 24-hour website session. Expired leases block new connections; established game connections may finish. No implicit lease grant from guest access, status checks, reset requests or forwarding headers supplied by a user. |
| NET-03 | Keep existing public SSH management and Wi-Fi failover during migration; close public RCON and firewall agent access. Dedicated Minecraft DNS name plus SRV preserves `romaetplus.amdreier.com` as both website and Java client server address. |
| NET-04 | Login immediately enqueues durable firewall work; fast polling and a bounded confirmation wait minimize delay. Login succeeds independently of firewall availability, with accurate applied/pending/unknown/capacity-exhausted status. |
| MC-01 | Track successful Minecraft logins by authenticated UUID, observed username, IP and UTC time independently of website accounts. Implement native log ingestion if the real-server feasibility gate passes; otherwise defer collection, retain schema. No automatic IP-history expiration; owner-only history, never used to authorize access. |
| DC-01 | Retain `/verify`, `/reset-password`, `/whitelist`, `/status`, `/help`. Explicit guild/channel and role policies, configured IDs, no Administrator permission. `/whitelist` requires Trusted or explicitly configured owner/admin authority; native whitelist success must be verified before success is reported; identity-level claims require identity-level evidence, narrow supported operation if unavailable. Optional Whitelisted role remains bookkeeping, not access authority. |
| SYNC-01 | Domain change and durable synchronization request commit atomically. Website reports saved desired state separately from applied state. Automatic retry and periodic reconciliation; operator can request sync and inspect status. No reliance on pod lifetime for durable work. |
| OPS-01 | Owner-only CLI reuses domain services for seeding, account recovery, management, and synchronization. Every command/subcommand supports help and --help without production credentials. No separate public admin endpoint or app-level administrator roles. |
| OPS-02 | Pin game version and container image; manually initiate automated, backed-up Minecraft upgrades with compatibility checks, maintenance and data-aware rollback. Ordinary restarts never upgrade. |

## 3. User-visible flows

- **Login:** submit credentials, establish session, record login metadata, enqueue lease reconciliation, wait at most 2 seconds after commit for confirmation, redirect to homepage; refresh pending network status with bounded polling. If the firewall is unavailable, login still succeeds and network status indicates pending, not falsely authorized. Signup redirects to login (no implicit lease). Rate limits and generic auth failures apply.
- **Guest:** choose Continue as Guest, browse home/guide/nations; mutation forms are hidden, and backend independently rejects unauthenticated mutations. A later login is always available.
- **Linking:** authenticated website user requests a challenge. Discord proof is submitted through the slash command; Minecraft receives a private clickable URL and the same website account confirms via POST. A successful link immediately queues sync to existing nation. Unlink requires explicit confirmation.
- **Recovery:** generic public Minecraft reset request accepts website username, sends private URL if a linked player is online; Discord command issues private/ephemeral URL for the caller's linked account. GET displays confirmation only; POST changes password. Expired, superseded or consumed links cannot be reused.
- **Nations:** roster and membership status public; create, join/request/cancel, leader-only moderation and settings authenticated. Display desired state immediately and indicate pending/failed integration where relevant. No claim that a browser can probe arbitrary Minecraft TCP connectivity.
- **Status:** distinguish server online/offline/unknown from current network lease desired/applied status. A lease is not proof of an end-to-end successful game connection.

## 4. Nonfunctional requirements

| ID | Requirement |
|---|---|
| NF-01 | Use Node.js/strict TypeScript, PHP presentation, MySQL/InnoDB, direct SQL, npm workspaces, Docker/Compose, K3s and Kustomize. Separate backend, bot, worker, firewall agent and frontend processes. No ORM, Redis, broker, service mesh or frontend framework. |
| NF-02 | No secrets, production private addresses, real account data, private keys, tokens, or logs in Git or images. Keep privileged interfaces private and credentials scoped. |
| NF-03 | Application remains correct with duplicate requests, parallel mutations, failed transactions, delayed external updates, process interruption, and worker restarts. External consistency is eventual; no guarantee of exactly-once remote effects or uninterrupted access. |
| NF-04 | Fail closed on uncertain authorization or destructive external resource identification. Preserve SSH during host changes. Never grant game access if the firewall policy is missing. |
| NF-05 | All long-running applications have structured logs, health/readiness semantics, bounded I/O, graceful shutdown and resource requests. Health checks must not create restart storms during external outages. |
| NF-06 | Production changes reproducible through documented scripts, manifests and explicit manual releases. Automated build and tests in GitHub Actions. Local mock integrations require no production credentials. |
| NF-07 | Single control plane, single replicas, node-local durable storage. Process recovery is a goal, physical machine failover is not. Back up before migration and destructive operations; long-term backup automation later. |
| NF-08 | Preserve portfolio availability and URLs when shared ingress changes; portfolio code and deployment lifecycle remain independent. |
| NF-09 | Propagate validated trace/request identifiers through internal HTTP, structured logs and durable jobs; record execution traces for coalesced work. Internal routes have no version prefix; header-based compatibility tracking and coordinated upgrades. |

## 5. Explicitly deferred

State-management UI/API, additional leadership roles, canonical identifier renaming, email registration/recovery, administrator dashboard, extra Discord slash commands, manual player-facing authorize/revoke network controls, frontend visual redesign, VPN-only SSH, high availability/distributed storage, scheduled off-machine backup system (on-demand upgrade backups required), advanced monitoring stack, arbitrary multi-guild support, Minecraft plugins, and portable third-party deployment support. Basic CLI operations and pre-cutover backups are not deferred. Rate limits, security validation, and tests are not optional follow-up work.

## 6. Migration data policy

Fresh schema and positive IDs; no generic legacy import or legacy password verifier. Retain original snapshot for recovery. Seed only approved users, nations, memberships and identities; a user with no password receives an owner-issued setup link. Do not claim an external identity by a username alone during seeding: operator must confirm the real external ID. Keep world, native whitelist, ops, bans and approved datapacks. Explicitly approve any destructive team/Discord cleanup after inventory and dry run. Never assume a Discord resource is owned based on a name match. Existing sessions, temporary tokens and historical network authorizations are discarded. Exact selected resources and user records are collected at cutover, not embedded in this repository. Website login metadata starts empty; Minecraft login collection starts at activation, not by importing old logs.

## 7. Cross-cutting correctness refinements (0.3)

- External teams and roles are eventual community-management state, not instantly revocable security boundaries. Website authorization remains transactional. Do not attach privileged operations or highly sensitive resources to eventual team/role membership. Offline Minecraft name reuse may temporarily misassign gameplay teams if vanilla is name-based; Phase 1A establishes the achievable contract.
- Network admission is bounded by active distinct IPv4 capacity, not the number of lease rows. A successful website login may report `capacity-exhausted` without a lease; renewals of already-active addresses remain possible. Network status is a last observation, not connectivity proof. Website/game sources may differ.
- Maintenance can stop all traffic and writers. Verify termination and resolve ambiguous remote effects before dependent changes. Durable disabled/observe/managed modes are ownership policy, not a distributed pause barrier.
- Manual backup commands, off-machine copies, separate secret recovery, documented cadence/data-loss window and restore rehearsal are required before cutover. Scheduled automation remains deferred.
- Minecraft login history remains owner-only and has no automatic expiry; missing ambiguous events is preferable to incorrect attribution.
