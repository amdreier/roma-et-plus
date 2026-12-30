#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Own project + volume; never touch rep-phase2 (which may contain manual UI data).
compose() { docker compose --project-name rep-phase6a --env-file .env.phase2 -f compose.phase2.yaml "$@"; }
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
  test) compose run --rm -T -e REP_PHASE6A_LAB=1 tools node --test tests/integration/reconcile.integration.mjs ;;
  down) compose --profile '*' down --remove-orphans ;;
  *) echo 'Usage: phase6a.sh setup|test|down' >&2; exit 2 ;;
esac
