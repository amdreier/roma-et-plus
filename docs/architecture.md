# Application architecture

[Design index](README.md) · [Requirements](requirements.md) · [Database](database.md)

## 1. Components and dependencies

```mermaid
flowchart TD
    Browser -->|HTTPS| Ingress[Traefik]
    Ingress --> PHP[PHP frontend]
    Ingress --> Portfolio[Separate portfolio]
    PHP -->|Private HTTP / session| API[Node backend]
    Bot[Discord Gateway bot] -->|Service-authenticated commands| API
    Bot <-->|Gateway / replies| Discord[Discord]
    API --> DB[(MySQL)]
    CLI[Owner CLI] --> Domain[Same domain services]
    Domain --> DB
    API -->|Status / verification / whitelist| MC[Minecraft]
    Worker[Integration worker] -->|Claim / desired state / metadata| DB
    Collector[Optional Minecraft log sidecar] -->|Scoped event ingestion| API
    MC -->|Read-only persistent logs| Collector
    Worker -->|REST| Discord
    Worker -->|RCON teams| MC
    Worker -->|Authenticated lease snapshot| Agent[Firewall agent]
    Agent --> Guard[Host nftables guard]
    Player[Minecraft client] --> Guard --> MC
```

The CLI executes in the backend image under restricted operator access. Its direct calls to the shared service modules are not a second independent business-logic implementation. Integration-only CLI inspection and ownership-adoption commands run in the worker runtime with its existing scoped credentials; no extra production admin process. Network operations inside domain services are explicitly split from database transactions. The worker is a separate process; Discord Gateway availability does not gate its REST operations. API and worker share Minecraft adapter code but have different operation responsibilities.

| Process | Responsibilities | Explicitly not responsible for |
|---|---|---|
| PHP frontend | HTML, templates, form routing, secure cookie transport, guest selection, escaping, redirects | SQL, password verification, deciding nation authorization |
| Backend | Session and token authority, activity ingestion, domain validation, transactions, queries, outbox creation, private API, bounded interactive RCON calls | Discord Gateway connection, continuous external reconciliation |
| Discord bot | Guild-scoped slash commands, command authorization, response transport, relevant guild/member events | SQL mutations, direct nation role/channel management |
| Worker | Durable outbox claims, integration state, retries, external reconciliation, periodic scheduling | Website auth, independent decisions about membership |
| Firewall agent | Validate authoritative lease snapshot, update dedicated host sets, report applied revision/health | Issue leases, arbitrary firewall rules or shell commands, MySQL access |
| Minecraft | Vanilla Java gameplay, online-mode UUIDs, native whitelist, RCON | Website authentication, database ownership |
| Minecraft login collector (conditional) | Parse successful native login records, durable cursor, retry deduplicated events | DB/RCON access, network authorization, website identity verification |
| MySQL | Durable state, transactional invariants, sessions, outbox, integration metadata | External networking or process orchestration |
| CLI | Owner operations using shared domain services, dry-run plans, seeding, diagnosis | General SQL console, separate admin web service |

## 2. State ownership

| Resource | Authority | Replicas / observations |
|---|---|---|
| Website users, password credentials, sessions, link associations | MySQL | None in PHP |
| Nations, leaders, memberships, states, requests | MySQL | Minecraft teams and managed Discord roles |
| All Minecraft teams: existence, identifier, display name, color, membership | MySQL desired state | Actual scoreboard; initial adoption/cleanup requires approval; unmanaged gameplay properties remain server-owned |
| Minecraft UUID / current profile name | Minecraft authenticated identity | MySQL UUID mapping and cached name |
| Discord snowflake / username / guild membership | Discord | MySQL verified identity and observed metadata |
| Discord managed role/channel ownership | Persisted mapping + approved provisioning intent | Actual Discord IDs and channel state |
| Archive messages | Discord | Minimal archive metadata in MySQL |
| Native Minecraft whitelist, operators, bans, world | Minecraft | Status observations only; no second whitelist authority |
| Minecraft login history | Observed authenticated server events, persisted in MySQL by backend | Historical UUID/name/IP observations; association via current verified link only |
| IP access | MySQL active lease union | Applied nftables sets and generation |
| Configuration | Git manifests + provisioned environment | Runtime deployments |

Leaving Discord or changing an external username does not change website nation membership. The worker can observe absence, update safe metadata, and retry when the user returns; never import an external manual team/role edit as a desired membership change. Whitelisted role is an optional bookkeeping action, not a condition for logging in or linking.

## 3. Communication and trust

| Link | Transport | Authentication / protection |
|---|---|---|
| Browser → ingress/PHP | HTTPS | Opaque session cookie, CSRF protection, origin policy |
| PHP → API | ClusterIP HTTP | Dedicated frontend service credential; forwards user token separately and verified client IP for login, network status and abuse limiting |
| Bot → API | ClusterIP HTTP | Separate bot credential and caller Discord ID from authenticated interaction |
| Collector → API | Private scoped HTTP or HTTPS | Dedicated ingestion credential; only login-event route, no session or domain mutation privilege |
| API/CLI → DB | Private ClusterIP MySQL | Backend scoped SQL user, CLI in same trusted runtime |
| Worker → DB | Private MySQL | Distinct read-domain/write-integration permissions |
| API/worker → Minecraft | Private RCON TCP | RCON secret; host firewall and source restrictions; no public forwarding |
| Worker → agent | Private authenticated HTTPS (preferred) or explicitly isolated LAN HTTP with scoped credential; final transport tested | Separate agent credential; strict schema, revision and expiry checks |
| Worker/bot → Discord | HTTPS / Gateway | Restricted bot identity, shared token provisioned outside Git |

Internal HTTP is a deliberate initial simplicity trade-off for a trusted, isolated cluster; bearer credentials must not travel over the public network. If the private LAN can be observed by untrusted devices, encrypt agent traffic or keep it within a verified protected transport. RCON itself is not encrypted: restrict to the trusted wired path, consider encrypted overlay if threat model changes. See [security](security.md) and [infrastructure](infrastructure.md).

## 4. Application layering

Routes authenticate and validate runtime inputs, call domain services, and translate typed errors. Services enforce authorization and transaction boundaries. Repositories are small parameterized SQL functions accepting a transaction or pool executor. Adapters encapsulate external protocols and convert unreliable/ambiguous responses into typed results. Shared contracts define data exchanged by the Node processes and test fixtures; PHP validates API response shape at its boundary. Use dependency injection via ordinary function parameters/interfaces for tests, not a framework.

## 5. Failure behavior

| Failure | Expected result |
|---|---|
| PHP down | Website unavailable, worker/bot independent |
| Backend down | No new web/bot mutations; queued reconciliation can proceed |
| Discord Gateway down | Commands unavailable; worker REST integration still works if Discord REST is up |
| Discord REST down | Other lanes proceed; Discord retries; stale permissions explicitly surfaced |
| Minecraft down | Nation mutations commit; team work retries; interactive links/whitelist report unavailable |
| Agent down | Existing kernel timeouts remain; new IP leases pending; static deny remains |
| MySQL down | No new authoritative state or valid session checks; no destructive reconciliation from failed reads; existing firewall leases expire normally |
| Login collector down | Game and web remain available; resume from durable cursor, surface gaps; no access-policy effect |
| Worker crashes after remote call | Claim recoverable; read-before-retry or ambiguous resource recovery, never assume exactly-once |
| Web node fails | Control plane and DB unavailable; game may continue on already-running Minecraft node subject to existing leases; no failover promise |
| Minecraft node fails | Game and firewall unavailable; web remains independently functional where dependencies allow |

Each process runs as a single initial replica. Worker lanes for Minecraft, Discord, and firewall make progress independently with bounded concurrency. Bot and worker share Discord rate-limit budget; coordinate by conservative throttles and response handling, not an extra service. Rollout strategy avoids overlapping singleton worker/agent/bot processes. Durable queue semantics remain safe after ordinary crashes; remote calls without fencing cannot be made exactly-once.

## 6. Correlation and release compatibility

At trusted entry points (PHP, bot interactions, CLI, scheduler and collector), generate trace context. Internal HTTP calls propagate W3C `traceparent` and unique `X-Request-ID`; Node uses AsyncLocalStorage and PHP uses per-request context. Every structured log includes trace/request context where applicable; startup and periodic activity get their own context. Outbox rows preserve originating trace ID; worker passes have a separate execution trace and record covered job IDs/revisions. RCON/Discord adapters log safe operation metadata under that context, without forwarding secrets or inventing external trace support. See [API](api.md) and [operations](operations.md). Unversioned routes use contract and release headers; incompatible releases require coordinated stop/update/start or proven backward compatibility.

## 7. Coordination and authority boundaries (0.3)

Unmanaged Minecraft team properties are Minecraft/operator-owned; new teams use native defaults. Website authorization is transactionally checked; Discord permissions and Minecraft team memberships are eventually consistent and may temporarily be stale even after revalidation. They are not high-sensitivity security boundaries. Full passes may make progress without certifying a revision; see [synchronization](synchronization.md).

The worker reads restricted projections (no password verifiers, token digests or activity history) and writes only its own integration metadata and work state. Durable per-service modes authorize external operations; disabled means no external calls, observe means read-only, managed permits approved mutations. Interactive backend/bot integration writes obey these modes too. They are not lifecycle barriers. During maintenance close applicable traffic and stop all conflicting writers (including backend/bot/CLI as applicable), verify termination on the host when needed and inspect uncertain remote outcomes. Restart in controlled order. No distributed pause/fencing machinery.
