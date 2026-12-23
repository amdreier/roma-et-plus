# Roma Et Plus

Community management for a Minecraft server and Discord guild. See the [reviewed system design](docs/README.md) for the long-term specification and [implementation status](docs/implementation/phase-01.md) for what actually exists.

## Development — Phase 1

Requirements: Git, Node 24.24.0 (see `.nvmrc`), npm, PHP 8.3+ CLI, Docker with Compose v2, Bash, curl and Make (optional). Use a local development checkout, not either production machine.

```sh
nvm use
npm ci                 # first commit: npm install to generate package-lock.json
npm run setup:local    # creates .env without printing secrets; does not overwrite
npm run check
bash scripts/php-lint.sh
php tests/unit/php-foundation.php
docker compose up --build --wait
bash scripts/smoke.sh
```

Open <http://127.0.0.1:8080/>. Only the local PHP frontend is published; other services are on the Compose network. The page displays mock unknown game status and whether the private API was reachable. Stop with `docker compose down` (retains named volumes). `docker compose --profile database up -d mysql` optionally starts an empty local MySQL instance; no app uses it yet. Do not use production credentials. Do not run this scaffold in production.

Offline CLI: `npm run repctl -- --help` or `npm run repctl -- nation help` after building. Commands with actual mutations arrive in later phases.

The root Makefile wraps common commands; `npm run format` formats implementation files (not reviewed design documents). Use the committed lockfile and `npm ci` after initial setup. Do not commit `.env`, credentials, `dist/` or `node_modules/`.
