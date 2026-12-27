# Phase 2 — Database foundation

[Design index](../README.md) · [Database design](../database.md) · [Phase 1A results](phase-01a-results.md)

Status: implementation candidate; local and CI real-MySQL acceptance required. No production changes.

## Scope

- MySQL 8.4 LTS, development image `mysql:8.4.13.1` (record the actual image digest and server version during acceptance; production digest pinning is later).
- Initial numbered SQL migration plus runner-owned history table (19 tables total), UTC microsecond timestamps, exact BIGINT strings, UUID binary encoding, binary IPs, named foreign keys, uniqueness and CHECK constraints.
- A dedicated migration connection holds the named advisory lock and performs all DDL. Record started before DDL, validate table/column/constraint inventory and required seeds, store completed checksum and normalized SHOW CREATE TABLE fingerprint. Repeated setup checks history and drift; excludes changing AUTO_INCREMENT counters. Fingerprint is intentionally version-sensitive: investigate differences after a server upgrade or restoration rather than auto-accepting them. The first migration is the only supported migration; extend the manifest and verifier when 002 is actually introduced. Never edit completed SQL or clear migration history to force a rerun.
- `schema_migrations.schema_digest CHAR(64) NULL` is the additional implementation metadata (required on completion); it records the observed verified schema, not a cryptographic defense against a malicious schema owner. The committed SQL and explicit manifest establish expected initial shape. No transactional rollback of DDL is assumed.
- Fresh initialization seeds two mutexes, a random generation UUID, and three disabled integration targets; no users, nations or legacy data.
- `@rep/database`: load validated dev/test configuration, bounded pool (fail fast if all connections occupied), explicit UTC/strict session configuration, READ COMMITTED transaction helper, bounded retries of fully rolled-back lock failures, unknown commit outcome with no retry, read-only REPEATABLE READ snapshot and one database UTC timestamp. SQL execution and lock/connect budgets are bounded where configured; production request/dependency deadlines and network-stall behavior remain implementation gates. Callbacks must not perform external I/O, nested transactions, DDL, commit/rollback or session mutations. Call `pool.end()` during application shutdown when connected in Phase 3/6.
- `lockMutex`, `lockUsers`, `renewLease`, `enqueueReconciliation`, `recordMinecraftLogin` implement limited persistence primitives, not domain/API authorization. Caller must obey global lock order and validate a trusted public IPv4; use shared admission capacity 4096. No authorization via history. The event persistence helper rejects conflicting replay, normalizes IPv4-mapped IPv6, preserves exact stored timestamp, does not establish that a collector event is genuine.
- SQL does not enforce all cross-row business invariants (leader is a member, eligible applicant, challenge binding, etc.). Implement these under the designated mutex/user-lock protocols in Phases 3–4. Validate fixed-size binary values before insertion; MySQL BINARY columns pad shorter input. No session issuance, password hashing, real collector, worker processing, or production integration privileges are enabled yet.
- Separate lab owner, backend, and worker database credentials. Backend can mutate domain and enqueue desired work, not certify applied state or switch ownership mode. Worker gets column-level user reads, necessary integration snapshots, narrow observed-name updates, and integration metadata updates; cannot read verifiers, sessions, token digests, or login history. Cached name refresh must be conditioned on exact current external ID and is not authoritative. Application policy still constrains valid writes within granted columns. Lab root never supplied to Node tools; production grant provisioning, TLS and restore are later gates.

## Local acceptance

Run from the REP repo, with local Docker Desktop/Compose, Node from `.nvmrc`, and a clean committed Phase 1A baseline. This lab is a separate Compose project (`rep-phase2`), isolated DB name `repphase2test`, no host-published ports, no real credentials. The existing `compose.yaml` and Phase 1 scaffold are not changed. Use only this local test project. Do not run tests against development data you care about or production.

The patch intentionally leaves the root `tsconfig.json` alone (its formatting changed during Phase 1). Add the new project reference before installing dependencies:

```bash
node --input-type=module <<'JS'
import fs from 'node:fs';
const path = 'tsconfig.json';
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
if (!config.references.some(ref => ref.path === 'packages/database')) {
  config.references.push({ path: 'packages/database' });
  fs.writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
}
JS
```

```bash
npm install                   # update lockfile for the new workspace/dependency
npm ci
npm run format
npm run format:check
make check
php tests/unit/php-foundation.php
npm run db:setup              # generate .env.phase2, start DB, create accounts, build tools, migrate, grant
npm run db:migrate            # expect unchanged
npm run db:status
npm run test:integration      # real MySQL; repeat to check cleanup/reusability
npm run test:integration
npm run db:down                # keeps only the lab named volume
```

The existing Phase 1 smoke workflow still runs; the additional database workflow runs the same isolated setup and real integration tests. Use `git check-ignore .env.phase2`; commit package-lock.json, never `.env.phase2`. If setup fails, retain the error and inspect; do not silently remove history. This is a disposable lab, so if a failed initial migration needs recreation, only after verifying the project and that no data matters, run `docker compose --project-name rep-phase2 --env-file .env.phase2 -f compose.phase2.yaml down --volumes`. Then rerun setup with the retained credentials. This is destructive to the lab volume only. Never apply that procedure to production. Keep `.env.phase2` until the lab volume is removed; regenerating it alone will not rotate passwords in an existing DB.

To record server version and image digest (no secret output):

```bash
docker compose --project-name rep-phase2 --env-file .env.phase2 -f compose.phase2.yaml exec -T mysql mysql --version
docker image inspect mysql:8.4.13.1 --format '{{json .RepoDigests}}'
```

## Test matrix

| Test area | Expected evidence |
|---|---|
| Fresh migration, repeat | Applied then unchanged; all 19 tables, required seeds, modes disabled |
| Advisory lock | Contending runner refused; same connection for lock and DDL |
| History | Simulated started/incomplete and checksum mismatch refused; altered schema refused |
| Membership | Case-insensitive username uniqueness, leader uniqueness, composite state/nation FK, rollback, two-session mutex contention |
| Identities/tokens | Unique external IDs, expiry constraints, cascade deletion; actual auth/identity race tests follow in Phase 3/4 |
| History | Unique event ID; identical replay succeeds, conflict rejected; remains after user deletion |
| Values | Unsigned BIGINT exact beyond JS safe integer; lossless SQL UTC, explicit API truncation |
| Lease admission | Two different IPs race at capacity one; only one admitted; shared address renewable; revision/outbox atomic and observation requests distinct |
| Privileges | Worker permitted snapshot/observation but denied auth/history/domain writes; backend denied applied state, mode, history deletion and migration changes |
| Resource lifetime | Discord historical resource row survives nation deletion; intent nonce unique |
| Transaction error | Unit tests simulate ambiguous commit and bounded lock retry; actual outage injection remains later |

Schema tests use synthetic records. DDL/history drift test deliberately edits/restores lab migration metadata; never run it on production. A full recovery rehearsal from an actual interrupted DDL, deployment-grade restore, effective TLS and production DB credential rotation remain later gates.

## Remaining phases

Phase 3 will connect the backend using its own DB account, implement peppered scrypt, session/token lifecycle, login metadata/lease transactions and race tests. Phase 4 adds domain services and membership invariants. Phase 6 connects worker and optional collector, and implements exact outbox claiming/coalescing, external convergence and retry semantics. Phase 8 implements the agent and verifies payload/clock/restart behavior; Phase 9/11 cover production schema jobs, privileges, backups and restoration. Phase 1A protocol results are unchanged.
