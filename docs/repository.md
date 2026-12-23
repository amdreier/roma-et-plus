# Repository and engineering conventions

[Design index](README.md) · [Operations](operations.md) · [Testing](testing.md)

## 1. Repository boundaries

All REP design documents live in REP `docs/`. `roma-et-plus` is a dedicated monorepo, intended public if owner confirms. Incorporate needed bot code from its existing repo with attribution/history preserved as practical; archive old bot repo only after migration. Portfolio remains `amdreier-dot-com` with independent image/deployment; private `homelab-infrastructure` owns host bootstrap, router/firewall policy, K3s, ingress and shared storage/certificates. Do not publish private topology, production IDs, credentials, user records or backups. Application manifests are parametrized and contain only safe defaults; private overlay or provisioned configuration supplies actual addresses and secrets.

```text
roma-et-plus/
  apps/
    frontend/                 # PHP; public/, templates/, src/, Dockerfile
    backend/                  # routes, services, repositories, security, CLI
    discord-bot/              # gateway, commands, events, private API client
    worker/                   # queue, lanes, reconcile, scheduler
    minecraft-agent/          # private HTTP, lease validation, nft adapter
    minecraft-log-collector/  # conditional sidecar; native log ingestion
  packages/
    contracts/                # Zod schemas, DTOs, errors, color catalog
    database/                 # mysql2 pool, transaction helpers, migration runner
    integrations/             # Minecraft / Discord / agent interfaces + adapters
    common/                   # only proven shared config/logging/trace/lifecycle utilities
  database/
    migrations/               # 001_initial.sql, subsequent numbered SQL
    fixtures/                 # synthetic test seeds only
  deploy/
    kubernetes/
      base/                   # namespace, workload, service, policies, PVC templates
      overlays/development/   # safe local examples
      overlays/production-example/
    docker/                   # shared build assets if useful
  tests/
    unit/ integration/ e2e/ fixtures/
  scripts/                    # small shell/Node operational commands
  docs/                       # this specification, later ADRs and runbooks
  .github/workflows/
  compose.yaml
  package.json                # npm workspaces
  package-lock.json
  tsconfig.base.json
  .env.example
  .gitignore
  .dockerignore
  Makefile
  README.md
```

Avoid shared package dumping ground; packages export stable small interfaces. Backend domain services reused by CLI within same app; integration-only CLI subcommands are packaged with the worker and use existing restricted adapters/metadata access. Worker DB repositories restricted to read-domain and write-integration. No bot SQL, no frontend SQL, no worker-owned business mutations. No cross-app imports of private implementation modules. Integration mocks implement the same interfaces as production adapters.

## 2. Stack and tooling

| Area | Selection |
|---|---|
| Runtime | Supported Node.js LTS, pinned version and image digest when implementing; PHP supported 8.x Apache image or equivalent |
| Language | Strict TypeScript, ESM, standard `tsc`, no framework beyond Express |
| CLI | Commander.js, nested command help and offline argument parsing |
| Validation | Zod at all untrusted data boundaries |
| DB | mysql2/promise, direct SQL; no ORM |
| Discord | discord.js Gateway and REST modules |
| Minecraft | Small supported RCON client behind adapter; verify exact library/version before pinning |
| Agent | Node/TypeScript with fixed executable or netlink adapter, no shell interpolation |
| Tests | Vitest, real disposable MySQL, fake clocks and integrations |
| Dev | Docker Compose, npm workspaces, ESLint/Prettier |
| Deployment | K3s, Kustomize, GitHub Actions and GHCR, manual production rollout |

Pin dependencies via lockfile; `npm ci` for builds. Avoid floating container tags. Multi-stage Dockerfiles build TypeScript then copy runtime artifacts/dependencies; no dev secrets or credentials in build args/layers. Use non-root runtime and minimal base images. Explicit health commands or HTTP endpoints. Keep PHP templating simple, common layout/escaping helpers, API client, no Composer until dependency warranted. No Nx/Turborepo, ORM, Redis, broker, frontend JS framework, GitOps controller, service mesh or distributed storage.

## 3. Coding rules

Strict TS with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` where feasible. Treat external JSON and DB rows as unknown until validated/mapped. No JS Number for snowflakes/bigint revisions. Use explicit null semantics, not truthiness. Validate configuration at startup; no missing-secret fallback. Use ordinary functions or small classes with explicit dependencies; avoid generic repositories and dependency injection frameworks. Typed application errors; catch unknown errors and map to sanitized response/log. Parameterized SQL, no string concatenation with input. All transactions and network operations have timeout and cleanup. Shutdown stops accepting requests, drains bounded work, closes resources. Avoid unhandled promise rejections. Public contracts documented and tested. Avoid logs with secret arguments.

## 4. Development and CI

`docker compose up --build` starts frontend, backend, worker and disposable MySQL plus mock adapters; bot uses fake interaction harness or optional test guild profile; agent uses fake nft adapter. No host network/NET_ADMIN in default Compose. Optional integration profile with disposable real vanilla server and separate Discord test guild, manually configured. Local mock data seeded deterministically; no production service secrets. GitHub Actions runs lint, format, typecheck, unit, MySQL integration, PHP lint, build and smoke tests; publish images only for approved branch/release after checks. No production kubeconfig or SSH key in GitHub Actions. Deploy manually using documented release identifiers. Scan dependencies/images with suitable tooling and review critical vulnerabilities; pin actions to reviewed versions. See testing.

## 5. Documentation policy

Each PR that changes behavior updates corresponding docs, contracts and tests. Record significant decisions as short ADRs in `docs/decisions/` (context, decision, alternatives, consequences, status). No ADR required for trivial refactors. Keep actual environment-specific runbook values in private infrastructure repo, linked conceptually from REP docs. License is owner decision; preserve applicable third-party licenses. Root README will document quick start and link to design. Versioned design review changes should be reflected consistently across files.

## 6. Feasibility evidence

Keep Phase 1A synthetic scripts/configs and sanitized results under `experiments/phase-01a/` or `docs/implementation/`; never commit raw Minecraft logs, Discord IDs/tokens, player credentials, private IPs or test world. Phase 1 remains unchanged. Prefer exact tested version/digest and documented command/response fixtures over speculative adapter APIs. See [runbook](implementation/phase-01a.md).
