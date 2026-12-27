#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Fixed project, files and env isolate the lab from the existing Compose stack.
compose() { docker compose --project-name rep-phase2 --env-file .env.phase2 -f compose.phase2.yaml "$@"; }
case "${1:-}" in
  setup)
    node scripts/phase2-env.mjs
    compose config --quiet
    compose up -d --wait --wait-timeout 180 mysql
    compose exec -T mysql sh /rep-admin/provision-lab.sh accounts
    compose build tools
    compose run --rm tools
    compose exec -T mysql sh /rep-admin/provision-lab.sh grants
    ;;
  migrate) compose run --rm tools ;;
  status) compose ps; compose run --rm tools node scripts/phase2-db.mjs status ;;
  test) compose run --rm tools node --test tests/integration/database.integration.mjs ;;
  down) compose down ;;
  *) echo 'Usage: phase2.sh setup|migrate|status|test|down' >&2; exit 2 ;;
esac
