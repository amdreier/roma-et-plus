#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose --project-name rep-phase2 --env-file .env.phase2 --env-file .env.phase3 -f compose.phase2.yaml -f compose.phase3.yaml "$@"; }
case "${1:-}" in
  test) compose run --rm tools node --test tests/integration/domain.integration.mjs ;;
  smoke) compose run --rm tools node tests/integration/domain-smoke.mjs ;;
  *) echo 'Usage: phase4.sh test|smoke' >&2; exit 2 ;;
esac
