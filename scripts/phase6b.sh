#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose --project-name rep-phase6b --env-file .env.phase2 --env-file .env.phase3 --env-file .env.phase5 --env-file .env.phase6b -f compose.phase2.yaml -f compose.phase3.yaml -f compose.phase5.yaml -f compose.phase6b.yaml --profile auth --profile web "$@"; }
case "${1:-}" in
  setup)
    [[ "${REP_MC_ACCEPT_EULA:-}" == TRUE ]] || { echo 'Review the Minecraft EULA; explicitly set REP_MC_ACCEPT_EULA=TRUE for this disposable lab.' >&2; exit 2; }
    node scripts/phase2-env.mjs
    node scripts/phase3-env.mjs
    node scripts/phase5-env.mjs
    node scripts/phase6b-env.mjs
    compose config --quiet
    compose up -d --wait --wait-timeout 180 mysql
    compose exec -T mysql sh /rep-admin/provision-lab.sh accounts
    compose build tools
    compose run --rm tools
    compose exec -T mysql sh /rep-admin/provision-lab.sh grants
    compose up --build -d --wait --wait-timeout 300 minecraft web-edge
    ;;
  probe) compose run --rm -T tools node scripts/phase6b-control.mjs probe ;;
  mode) [[ "$#" == 2 ]] || exit 2; compose run --rm -T tools node scripts/phase6b-control.mjs mode "$2" ;;
  canary) [[ "$#" == 2 ]] || exit 2; compose run --rm -T tools node scripts/phase6b-control.mjs canary "$2" ;;
  names)
    # Read-only audit of the ordinary website lab, not the new Minecraft lab.
    docker compose --project-name rep-phase2 --env-file .env.phase2 --env-file .env.phase3 -f compose.phase2.yaml -f compose.phase3.yaml run --rm --no-deps -T -e REP_NAME_AUDIT=1 -v "$PWD/scripts/phase6b-names.mjs:/app/scripts/phase6b-names.mjs:ro" tools node scripts/phase6b-names.mjs
    ;;
  status) compose ps ;;
  down) compose --profile '*' down --remove-orphans ;;
  *) echo 'Usage: phase6b.sh setup|probe|mode|canary|status|down|names' >&2; exit 2 ;;
esac
