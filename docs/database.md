# Database design

[Design index](README.md) · [API](api.md) · [Synchronization](synchronization.md)

## 1. Conventions

Fresh MySQL schema, InnoDB, `utf8mb4`, explicit collation per identity type, UTC database connections, strict SQL mode. Pin a supported MySQL release when implementing; validate against the exact image. Current 8.0 data is not imported wholesale. SQL uses placeholders; pool transactions use one connection, rollback on failure and release in `finally`. No external network I/O inside a transaction. Use `DATETIME(6)` in UTC, database-generated times and explicit timestamp comparisons. Use `INT UNSIGNED` positive auto-increment IDs for domain objects; `BIGINT UNSIGNED` sequence values are strings or bigint in TypeScript and decimal strings in JSON (never JS floating-point IDs). Opaque token hashes use `BINARY(32)`. Discord snowflakes use `VARCHAR(20) ASCII COLLATE ascii_bin`, UUIDs use `BINARY(16)` with canonical lowercase text at boundaries. Boolean values are constrained `TINYINT UNSIGNED`, not `BIT`.

This is a logical schema and constraint specification, not executable SQL. Migration 001 will turn it into DDL and test it on a fresh database. Types and indexes below are normative design proposals; migrations must explicitly name constraints. All required fields are NOT NULL unless marked nullable (`?`).

## 2. Schema catalog

| Table | Fields | Keys, checks and lifecycle |
|---|---|---|
| `users` | `id INT UNSIGNED AI`, `username VARCHAR(32)`, `password_hash VARCHAR(255)?`, `created_at`, `updated_at`, `last_login_at?`, `login_count BIGINT UNSIGNED DEFAULT 0`, `auth_version INT UNSIGNED DEFAULT 0`, `nation_id INT UNSIGNED?`, `state_id INT UNSIGNED?` | PK id; unique username under ASCII case-insensitive collation; FK nation restrict; composite FK `(state_id,nation_id)` → states `(id,nation_id)` restrict; CHECK state implies nation. Null password means pending setup, cannot log in. |
| `minecraft_accounts` | `user_id`, `uuid BINARY(16)`, `username VARCHAR(16)`, `verified_at`, `observed_at` | PK/FK user cascade; unique uuid; username cache indexed, not authority. ASCII case-insensitive name comparison. |
| `minecraft_logins` | `id BIGINT UNSIGNED AI`, `event_id CHAR(36) ASCII COLLATE ascii_bin`, `minecraft_uuid BINARY(16)`, `username VARCHAR(16)`, `ip VARBINARY(16)`, `logged_in_at`, `ingested_at` | PK id; unique event_id; indexes `(minecraft_uuid,logged_in_at)`, `(ip,logged_in_at)`, `logged_in_at`; IP length CHECK IN (4,16), normalize IPv4-mapped IPv6 to 4-byte IPv4; no FK to users or links. Append-only during normal operation; no automatic expiry. Collection conditional on real log-ingestion gate. |
| `discord_accounts` | `user_id`, `discord_id VARCHAR(20)`, `username VARCHAR(32)`, `verified_at`, `observed_at` | PK/FK user cascade; unique discord_id; cached username; ID binary comparison. |
| `sessions` | `token_hash BINARY(32)`, `user_id`, `created_at`, `expires_at`, `auth_version` | PK token_hash; FK user cascade; indexes user and expires_at; CHECK expires_at > created_at. |
| `nations` | `id INT UNSIGNED AI`, `identifier VARCHAR(32)`, `display_name VARCHAR(80)?`, `leader_id`, `color VARCHAR(16)`, `invite_only TINYINT UNSIGNED`, `created_at`, `updated_at` | PK id; unique ASCII binary identifier; unique leader_id; FK leader → users restrict; CHECK invite_only IN (0,1); enforce canonical alphabet in app and DB. Color is a single allowed Minecraft color name; derive RGB for website/Discord in shared catalog. |
| `states` | `id INT UNSIGNED AI`, `nation_id`, `identifier VARCHAR(32)`, `display_name VARCHAR(80)?`, `leader_id?`, `created_at`, `updated_at` | PK id; unique `(id,nation_id)` for composite FK; unique `(nation_id,identifier)`; FK nation restrict; FK leader → users restrict; unique nullable leader_id. State leader membership checked in service. |
| `nation_join_requests` | `user_id`, `nation_id`, `created_at` | PK user_id; FK user/nation cascade; index nation_id. |
| `discord_verification_tokens` | `user_id`, `token_hash`, `expected_username VARCHAR(32)`, `created_at`, `expires_at` | PK user_id; unique token_hash; FK user cascade; index expires_at. |
| `minecraft_verification_tokens` | `user_id`, `token_hash`, `expected_uuid BINARY(16)`, `expected_username VARCHAR(16)`, `created_at`, `expires_at` | Same token keys; expected UUID from authenticated online player, not from client assertion. |
| `password_reset_tokens` | `user_id`, `token_hash`, `source ENUM('discord','minecraft','operator')`, `created_at`, `expires_at` | Same token keys; one outstanding reset/setup token per user; all reset tokens invalidated on identity change. |
| `ip_access_leases` | `user_id`, `ip BINARY(4)`, `created_at`, `renewed_at`, `expires_at` | PK `(user_id,ip)`; FK user cascade; indexes `(ip,expires_at)` and expires_at; binary IPv4 only. |
| `domain_mutex` | `name VARCHAR(32)` | PK name; one seeded row `membership`; used for serialized related domain mutations. |
| `integration_targets` | `service ENUM('minecraft','discord','firewall')`, `desired_revision BIGINT UNSIGNED`, `applied_revision BIGINT UNSIGNED?`, `last_success_at?`, `last_error_code VARCHAR(64)?` | PK service; three seeded rows; revision increases whenever work requested; applied revision means confirmed at that time, not current real-time availability. |
| `integration_outbox` | `id BIGINT UNSIGNED AI`, `service`, `kind ENUM('reconcile','whitelist_role')`, `revision BIGINT UNSIGNED?`, `payload JSON`, `origin_trace_id BINARY(16)`, `state ENUM('pending','running','done','blocked')`, `attempts INT UNSIGNED`, `created_at`, `next_attempt_at`, `claim_id CHAR(36)?`, `claim_until?`, `finished_at?`, `error_code VARCHAR(64)?` | PK id; indexes `(service,state,next_attempt_at,id)`, `(state,claim_until)`; no cascading user/nation FK; payload contains no passwords/tokens. Reconcile rows have revision, optional role tasks have explicit IDs. |
| `discord_nation_resources` | `nation_id INT UNSIGNED`, `identifier VARCHAR(32)`, `role_id VARCHAR(20)?`, `text_channel_id VARCHAR(20)?`, `voice_channel_id VARCHAR(20)?`, `phase ENUM('provisioning','active','retiring','retired','blocked')`, `updated_at` | PK historical nation_id; nullable unique IDs; intentionally **no FK** to nations (must survive deletion); identifiers may repeat across historical generations. Retired rows keep archive ID and ownership history. Only live mapped IDs may be used for mutation. |
| `discord_resource_intents` | `id BIGINT UNSIGNED AI`, `nation_id`, `kind ENUM('role','text','voice')`, `nonce CHAR(36)`, `state ENUM('prepared','attempted','resolved','blocked')`, `resource_id VARCHAR(20)?`, `created_at`, `updated_at` | PK id; FK historical resource row restrict; unique nonce; at most one unfinished intent per nation/kind enforced by worker; record before external create. See synchronization. |
| `schema_migrations` | `version VARCHAR(64)`, `checksum CHAR(64)`, `applied_at` | PK version; immutable applied migration checksum. |

`created_at`, `updated_at`, `expires_at` and other times are `DATETIME(6)` unless specified. ID foreign keys use the exact referenced type. Token expiry CHECK and uniqueness are repeated on each token table. `nations.identifier` and `states.identifier` use ASCII lowercase `[a-z0-9_-]{1,32}`; exact alphabet/length and Discord normalization tested before release. New domain IDs are positive; no synthetic guest row. Usernames are proposed ASCII `[A-Za-z0-9_.-]{3,32}`; uniqueness case-insensitive, display original case. Display names need not be unique, may contain spaces and Unicode, but no control characters or unsafe directional formatting. Reject leading/trailing whitespace or normalize consistently. Minecraft 16 colors are fixed enum-like application values; Discord black mapping requires practical validation. No redundant `is_leader`, hex color, or external display-name columns on nations.

## 3. Relationships and constraints

```mermaid
erDiagram
    users ||--o| minecraft_accounts : links
    minecraft_accounts o|..o{ minecraft_logins : "matches UUID (logical, no FK)"
    users ||--o| discord_accounts : links
    users ||--o{ sessions : authenticates
    users ||--o{ ip_access_leases : authorizes
    users ||--o| password_reset_tokens : recovers
    users ||--o| minecraft_verification_tokens : challenges
    users ||--o| discord_verification_tokens : challenges
    nations o|--o{ users : membership
    users ||--o| nations : leads
    nations ||--o{ states : contains
    states o|--o{ users : membership
    users o|--o| states : leads
    users ||--o| nation_join_requests : submits
    nations ||--o{ nation_join_requests : receives
```

Membership is stored on `users` rather than a separate membership table because each user can belong to only one nation and one optional state. This avoids a duplicate membership relation and keeps reads simple. Leadership is stored on nation/state. Immediate SQL foreign keys cannot enforce the entire circular leader-membership invariant during creation; service transaction commits must enforce it. A composite state FK and CHECK prevent mismatched state/nation assignments. Account deletion is restricted if the user is a leader until an explicit transfer/deletion decision is made.

## 4. Transaction policy

At this scale use a **single database row mutex** for membership/nation/state changes, account links/unlinks and user deletion. Acquire `SELECT name FROM domain_mutex WHERE name='membership' FOR UPDATE` first, then lock affected user/nation records and perform fresh reads. This intentionally serializes infrequent related mutations across backend and CLI, avoids complex cross-nation lock ordering, and is not held during external calls. No other path may modify those relations without this protocol. Authentication and lease-only paths lock the affected user first and never acquire the membership mutex afterwards. Worker does not acquire it for remote calls. Operational adoption updates integration metadata only while affected lane is paused, revalidates ownership before later use. Integration-target rows are locked last in consistent service order. Use READ COMMITTED for application transactions and explicit locking reads for checks; multi-query reconciliation snapshots use a separate read-only REPEATABLE READ consistent snapshot. Deadlock/lock-timeout retry bounded (e.g. 3 attempts with jitter), whole transaction only, no remote effects inside. Return retryable error if exhausted. Commit ambiguity must not blindly retry destructive or non-idempotent operations; return unknown outcome and allow authoritative readback.

| Operation | Atomic changes / preconditions |
|---|---|
| Signup | Insert unique username and hash; no lease until login. |
| Login | Verify hash outside TX; lock user; recheck hash/auth_version and active password; create session, set last_login_at to database UTC now and increment login_count; renew IPv4 lease if valid and enqueue firewall revision with origin trace. After commit only, wait bounded time for applied status. If reset raced, restart verification or fail. |
| Minecraft event ingestion | Insert one validated event with unique stable event_id; identical replay succeeds without adding a row; same ID with different contents is a conflict. No user or lease mutation. |
| Logout | Remove matching session. Session-authorized mutations recheck live session/auth_version under user lock before committing. |
| Reset/setup | Lock user and token; verify hash, expiry, latest token; write password hash, increment auth_version, delete all sessions and reset tokens. Hash new password before short TX. |
| Verify link | Lock membership mutex and user; validate proof/token, identity and uniqueness; reject if already linked; insert association, invalidate reset and relevant challenge, enqueue relevant integration. |
| Unlink | Same mutex and user lock; delete association and challenges/reset token; enqueue relevant integration; Discord removal uses actual managed-role membership scan, MC removal uses all-team reconciliation. |
| Nation create | Actor unaffiliated, identifier unique; insert nation referencing actor, assign actor membership, clear request, create durable Discord resource record, enqueue both integrations. |
| Join/request | Re-read nation and user under mutex. Direct join only open; request only invite-only, replaces previous; clear request on joining. |
| Accept/reject/cancel | Recheck current leader or request owner, current request target and applicant eligibility. Accept sets membership and deletes request; reject/cancel delete request. |
| Open nation | Set all eligible pending applicants to member, discard invalid requests, remove all target requests, set open, queue both integrations in same TX. |
| Transfer/kick/leave | Verify actor and target, new leader is member, never leave nation leaderless. Leaving clears state affiliation and state leadership, queues sync. |
| Delete nation | Clear associated state leader/membership, delete states, clear all nation memberships and requests, mark resource row retiring, delete nation, enqueue both integrations. Historical resource row persists. |
| User delete | Reject active nation leader; clear state leadership, remove user with cascades, invalidate sessions and leases, queue all affected integrations. |
| Lease renewal | Validated IPv4, user exists, upsert expiry = DB now + 30 days, queue firewall. Prune expired rows in bounded batches; queue revision when needed. |
| Admin seed | Same services/invariants; can create pending user, explicitly attach verified-by-owner IDs and create nations. No generic SQL import. |

Every state mutation plus corresponding outbox rows and revision increments commits together. Multiple integrations requested in one transaction use fixed lock order. Session auth checks on reads use current database state; no cache of revocable authentication.

## 5. Migrations and maintenance

Numbered SQL files with checksum, applied in an exclusive migration Job before compatible workloads start. MySQL DDL may implicitly commit; migration runner records each completed migration, checks expected schema and refuses a partially applied/unknown state until inspected. No promise of transactional rollback for DDL. Fresh database setup is reproducible, test fixtures and production seed separate. Use separate database credentials for schema owner, backend and worker. Expired sessions/challenges and completed queue rows pruned periodically (initial completed work retention 30 days); keep unresolved jobs, historical ownership and archive records. Do not prune minecraft_logins automatically or treat its IPs as leases; track table growth. Login metadata is not a credential. No pepper stored in database; password_hash contains only the versioned salted verifier and pepper generation ID (see security). No secrets or real seed data committed. See [operations](operations.md) for audit and backup policy.

## 6. Activity queries

`last_login_at` is null until successful session issuance, and `login_count` starts at zero. Both update in the login transaction; rollback leaves them unchanged. A session refresh, signup, reset, or failed authentication is not a login. Treat BIGINT counts as decimal strings at JSON boundaries. Minecraft activity is queried by joining `minecraft_accounts.uuid = minecraft_logins.minecraft_uuid`; linking retroactively makes the account history queryable without rewriting history. Unlinking removes the association, not records; history denotes the Minecraft identity, not historical website ownership. Use indexed bounded owner-only queries; no public IP history or automatic deletion schedule. Deduplication IDs and checkpoint protocol are specified in [synchronization](synchronization.md).
