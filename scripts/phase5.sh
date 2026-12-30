#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose --project-name rep-phase2 --env-file .env.phase2 --env-file .env.phase3 --env-file .env.phase5 -f compose.phase2.yaml -f compose.phase3.yaml -f compose.phase5.yaml --profile auth --profile web "$@"; }
case "${1:-}" in
  setup)
    node scripts/phase5-env.mjs
    bash scripts/phase3.sh setup
    compose config --quiet
    compose up --build -d --wait --wait-timeout 180 web-edge
    echo 'Local HTTPS site: https://localhost:8443 (self-signed lab certificate)'
    ;;
  test)
    # Reset the ephemeral rate limits, not data. Run alone in the disposable lab.
    compose restart auth
    compose up -d --wait --wait-timeout 180 web-edge
    node --test tests/browser/frontend.browser.mjs
    ;;
  fixture) shift; compose run --rm --no-deps -T tools node scripts/phase5-fixture.mjs "$@" ;;
  status) compose ps ;;
  logs) compose logs --no-color web web-edge auth ;;
  down) compose --profile '*' down --remove-orphans ;;
  *) echo 'Usage: phase5.sh setup|test|status|down|fixture|logs' >&2; exit 2 ;;
esac
