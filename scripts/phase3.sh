#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose --project-name rep-phase2 --env-file .env.phase2 --env-file .env.phase3 -f compose.phase2.yaml -f compose.phase3.yaml "$@"; }
case "${1:-}" in
  setup)
    node scripts/phase3-env.mjs
    bash scripts/phase2.sh setup
    compose config --quiet
    compose up -d --wait --wait-timeout 180 auth
    ;;
  test) compose run --rm tools node --test tests/integration/auth.integration.mjs ;;
  smoke) compose run --rm tools node tests/integration/auth-smoke.mjs ;;
  operator-setup) [[ "$#" == 2 ]] || { echo "Specify a synthetic Lab_ username" >&2; exit 2; }; compose run --rm tools node scripts/phase3-operator.mjs "$2" ;;
  down) compose --profile '*' down --remove-orphans ;;
  *) echo 'Usage: phase3.sh setup|test|smoke|operator-setup|down' >&2; exit 2 ;;
esac
