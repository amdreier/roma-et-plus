#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose --project-name rep-phase6b --env-file .env.phase2 --env-file .env.phase3 --env-file .env.phase5 --env-file .env.phase6b -f compose.phase2.yaml -f compose.phase3.yaml -f compose.phase5.yaml -f compose.phase6b.yaml -f compose.phase6b2.yaml --profile auth --profile web "$@"; }
case "${1:-}" in
  inspect|plan) compose run --rm --no-deps -T tools node scripts/phase6b2-control.mjs "$1" ;;
  probe|apply)
    [[ "${2:-}" == LAB ]] || { echo 'Only on the disposable rep-phase6b world; explicitly pass LAB.' >&2; exit 2; }
    compose run --rm --no-deps -T tools node scripts/phase6b2-control.mjs "$1" ;;
  *) echo 'Usage: phase6b2.sh inspect|plan|probe LAB|apply LAB' >&2; exit 2 ;;
esac
