# API contract

[Design index](README.md) · [Security](security.md) · [Database](database.md)

## 1. Transport and conventions

Private unversioned API, JSON UTF-8; no general browser access or public CORS. PHP routes render HTML and submit POST forms even when calling PATCH/DELETE internally. Every non-health API route authenticates the calling service with `Authorization: Bearer <service-secret>`; frontend separately forwards the user's opaque credential in `X-REP-Session` (never a UID asserted by PHP). Bot and collector service credentials cannot use frontend-only routes; collector may use only its ingestion route. Backend checks session validity, authorization and runtime schemas independently. For routes requiring source-based abuse limits or network status, PHP forwards only a verified client IPv4 in a dedicated service header (or omits it when unavailable); the same canonical `X-REP-Client-IP` service header is used on login, network status and source-rate-limited routes. Service headers, request bodies and tokens are never logged. Private backend address provided by configuration, no client-controlled destination. Bounded request body (initially 16 KiB), timeout; propagate validated trace/request IDs as described below. No automatic retry of ambiguous mutation requests. IDs are integers for domain IDs, strings for Discord/UUID/revisions and BIGINT counts. JSON responses use camelCase and UTC ISO 8601 times.

Success envelope `{ "data": ... }`, optional `meta` for pagination/status. Error envelope `{ "error": { "code": "NATION_FULL_OR_CONFLICT", "message": "...", "requestId": "...", "fields": { ... } } }`; example code illustrative. Stable error codes used by frontend, not raw SQL/RCON text. No stack traces to clients. 200 successful read/update, 201 created, 202 accepted for private delivery requests (not proof the player received a message), 204 successful deletion/logout with no body, 400 malformed, 401 missing/invalid auth, 403 forbidden, 404 not found (may conceal inaccessible resource), 409 conflict, 422 invalid input, 429 rate limit with Retry-After, 503 dependency unavailable, 504 timeout/uncertain outcome. For desired state committed with pending sync use normal success status and explicit integration status, not 503.

## 2. Frontend service routes

G = guest permitted; U = authenticated user; L = current nation leader. All require frontend service authentication regardless of user status. All mutation request schemas reject unknown fields. No privileged action takes an actor UID from client input.

| Method/path | Access | Request | Result / behavior |
|---|---|---|---|
| POST `/auth/signup` | G | username, password | 201 user summary; no session; conflict for duplicate name. |
| POST `/auth/login` | G | username, password (verified IP only via `X-REP-Client-IP`) | 200 opaque sessionToken, expiresAt, user, network status; record successful login metadata, wait at most 2s after commit for relevant firewall confirmation; password failure generic. If no trustworthy IPv4 or capacity exhausted, login succeeds without a lease and reports `unknown` or `capacity-exhausted` respectively. |
| POST `/auth/logout` | U | empty | 204; revoke current session; frontend clears cookie even if session already invalid. |
| GET `/me` | U | — | Current account and links, nation/state affiliation, leadership derived, session expiry. |
| POST `/auth/recovery/minecraft` | G | username | Generic 202 response regardless of account/link/online state; bounded private delivery attempt with rate limit. No lease. |
| POST `/auth/reset-token/check` | G | token | Validity result only; does not consume; rate-limited. |
| POST `/auth/reset-password` | G | token, password | 204; consume atomically, revoke sessions. |
| POST `/me/discord/challenge` | U | discordUsername | 201 raw token and expiry; one outstanding challenge. |
| POST `/me/minecraft/challenge` | U | minecraftUsername | 202 private link delivery accepted; return definite failure or uncertain delivery accurately; no token in response. |
| POST `/me/minecraft/confirm` | U | token | 200 verified account; token belongs to current user. |
| DELETE `/me/discord` | U | — | 204; unlink and queue cleanup; already unlinked safe. |
| DELETE `/me/minecraft` | U | — | 204; unlink and queue cleanup. |
| GET `/nations` | G | optional page/limit (bounded) | Nation summaries and roster data; no external IDs or internal credential metadata. |
| GET `/nations/:id` | G | — | Nation detail, members, leader, invite policy; pending applicants visible only to leader or applicant (own request). |
| POST `/nations` | U | identifier, displayName?, color, inviteOnly | 201; creates nation and leader membership. |
| PATCH `/nations/:id` | L | displayName?, color?, inviteOnly? (at least one) | 200; opening atomically accepts eligible requests. identifier immutable. |
| DELETE `/nations/:id` | L | — | 204; PHP requires explicit confirmation; durable external cleanup. |
| POST `/nations/:id/members` | U | empty | 200; join open nation as self. |
| DELETE `/nations/:id/members/:uid` | U/L | — | 204; self-leave or leader kicks nonleader. |
| PUT `/nations/:id/leader` | L | userId | 200; transfer to existing member. |
| PUT `/nations/:id/requests/me` | U | empty | 200; replace pending request, only invite-only. |
| DELETE `/nations/:id/requests/:uid` | U/L | — | 204; applicant cancels own, leader rejects; must match target nation. |
| POST `/nations/:id/requests/:uid/accept` | L | empty | 200; recheck unaffiliated and current request. |
| GET `/server/status` | G | — | online/offline/unknown, optional player counts, observedAt; cached briefly. |
| GET `/me/network` | U | verified clientIpv4 via trusted service header | Lease expiry and `applied`, `pending`, `unknown`, `not-authorized`, `capacity-exhausted` (with safe delayed/degraded indicator), no other IP records. |
| GET `/me/sync` | U | — | Last observed integration revision/status for relevant services, explicitly global if only global revision known. |

All token checks use POST; no GET reset-token API route is registered. Public pages use a session token only if present; invalid/expired token is treated as guest on read-only views after clearing cookie. API uses 401 for protected actions.

## 3. Bot service routes

Bot validates guild ID, configured command channel restrictions and Trusted/owner role as applicable from authenticated Discord interaction. Backend verifies bot credential and explicit route scope, uses supplied Discord ID only as a trusted bot assertion, validates IDs and configured guild. Bot defers ephemeral reply before slow operations. For sensitive responses use ephemeral replies, never public messages.

| Route | Request | Behavior |
|---|---|---|
| POST `/bot/verify` | guildId, discordId, discordUsername, websiteUsername, token | Verify latest challenge, expected username and token; unique snowflake; queue role reconciliation. |
| POST `/bot/reset-password` | guildId, discordId | Resolve linked account by ID; create token and return private reset URL to bot; generic failure if no association. |
| POST `/bot/whitelist` | guildId, callerDiscordId, minecraftUsername, optional whitelistedRoleTargetId, authorization evidence from bot | Verify configured role/owner policy at bot boundary; backend accepts only trusted bot caller, validates target membership and input; RCON add + verify native whitelist; if requested enqueue durable optional role action. Return whitelist confirmed separately from role pending. |
| GET `/bot/status` | — | Same server status contract. |
| POST `/bot/member-event` | guildId, discordId, event enum join/leave/profile-change | Hint to reconcile; does not mutate desired nation membership or unlink. Cached username update only after trustworthy observation. |

`/help` is local, no API call. No other bot commands in the initial release. Optional whitelist role is applied only to the explicitly selected Discord member; never infer a Discord identity from a Minecraft name. Exact existing command option labels and channel policy to be checked in implementation against legacy UI.

## 4. Integration contracts

Agent private API (worker credential only): `GET /leases/status` returns `{instanceId, generation, appliedRevision, observedAt, guardHealthy, count}`; confirmation fields nullable when not verified. `PUT /leases` accepts `{generation, expectedInstanceId, revision: "123", leases: [{ip: "203.0.113.4", expiresAt: "..."}]}`. UUIDs canonical strings, revisions decimal strings. Reply `{instanceId, generation, appliedRevision, observedAt, count}` plus bounded private `observedLeases` (IP and conservative observed expiry per verified kernel element) only after serialized validation, atomic update and verified readback. Reject wrong instance/generation, older revision, invalid/capacity-exceeding payload; equal revision allowed for full refresh. Generation is provisioned via explicit maintenance, never negotiated by ordinary requests. Configure request byte cap to fit maximum supported distinct IP count (4096 provisional; e.g. 1 MiB agent-specific bound, test actual encoding); general backend 16 KiB cap unchanged. Absolute expiry and conservative clock allowance enforced; never truncate. Stale/ambiguous confirmation invalidated. See synchronization.

Minecraft and Discord adapters expose typed methods rather than public HTTP endpoints; see synchronization. All external calls have deadline and typed outcome (`confirmed`, `retryable`, `ambiguous`, `permanent`); transport success alone is not domain success.

## 5. Example shapes

```json
{
  "data": {
    "id": 12,
    "identifier": "upsr",
    "displayName": "UPSR",
    "color": "dark_red",
    "inviteOnly": false,
    "leaderId": 7,
    "members": [{"id": 7, "username": "Example", "minecraftUsername": null, "discordUsername": null}],
    "sync": {"minecraft": "pending", "discord": "pending"}
  }
}
```

Only public website IDs and intended roster names exposed. `displayName` is resolved fallback in read models, nullable in mutation/storage. Sync may be conservative global status, not a fabricated per-user confirmation. For mutations requiring user confirmation PHP renders a confirmation form and uses CSRF; no GET side effects. Public status payloads expose no internal errors or sensitive identifiers; safe request IDs remain available for troubleshooting. Health endpoints `/health/live`, `/health/ready` are private to cluster/probes; no authentication for minimal probe payload, network-restricted.

## 6. Version and trace headers

All internal HTTP clients send `X-REP-API-Version: 1` (contract version, independent of release) and `X-REP-Client-Version` (release). Servers return `X-REP-API-Version` and `X-REP-Service-Version`. Use one contract version per service interface initially; validate required headers on non-health internal routes, reject unsupported or missing contract with 400 and stable `API_VERSION_UNSUPPORTED` or `API_VERSION_REQUIRED`, before mutations. Health probes exempt; no version fields in JSON bodies or `/v1` route aliases. Keep shared schemas and test compatible clients; coordinate incompatible deployments, with maintenance downtime if necessary. Schema migration version is distinct.

W3C `traceparent` carries the 16-byte trace ID and 8-byte parent span ID; validate format and reject all-zero IDs. Generate new context at public ingress/application boundaries, do not trust internet-provided correlation metadata. Authenticated internal callers propagate trace context and a new `X-Request-ID` for each HTTP hop; receiving service validates or replaces invalid values and echoes its request ID in the response. Logs and errors carry safe correlation metadata only; never log entire headers. For RCON or external REST use local adapter spans, not private headers sent to third parties.

## 7. Conditional Minecraft activity ingestion

`POST /minecraft/logins` is private, accessible only with a separate collector credential (not frontend, bot or agent credentials). Accept one event per call initially: `{eventId, minecraftUuid, username, ip, loggedInAt}`. UUID is canonical, username valid Minecraft profile name, IP canonical IPv4/IPv6 literal, UTC timestamp from authenticated server record; reject invalid values, unreasonable future timestamps and unknown fields. Return 201 for a new event, 200 for an identical replay, 409 for same ID with conflicting data; retry ambiguous transport outcomes with identical event ID. No raw log lines, reset links or player commands sent. No public history endpoint or authorization effect; feature disabled if feasibility gate fails. Bounded requests and ingestion rate; invalid/ambiguous log observations are not fabricated.

## 8. Outcome recovery and conditional capabilities

No automatic ambiguous mutation retry. Read back association after unlink, canonical identifier and membership after create, membership after join, leader after transfer. Deliberate login can create another session; deliberate reset reissue supersedes old token. Whitelist readback must establish intended identity or report narrower name-level observation, not UUID verification; resolve ambiguous creation via durable Discord intent. Minecraft linking and recovery are independently gated; disabled feature returns a safe unavailable response (public recovery remains generic). Durable modes restrict interactive external writes. Explicit challenge cancellation is an authenticated same-user mutation; define route at Phase 4. Network `applied` means last confirmed eligible lease under current generation/instance and fresh observation, not connectivity.
