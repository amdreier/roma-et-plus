#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
project=rep-phase6c-live
compose() { docker compose --project-name "$project" --env-file .env.phase2 -f compose.phase2.yaml "$@"; }
setup() {
  node scripts/phase2-env.mjs
  compose config --quiet
  compose up -d --wait --wait-timeout 180 mysql
  compose exec -T mysql sh /rep-admin/provision-lab.sh accounts
  compose build tools
  compose run --rm tools
  compose exec -T mysql sh /rep-admin/provision-lab.sh grants
}
load_binding() {
  [[ -f .env.phase6c ]] || { echo 'Run dc:setup first' >&2; exit 2; }
  read -r guild category extra < .env.phase6c
  [[ "$guild" =~ ^[1-9][0-9]{0,19}$ && "$category" =~ ^[1-9][0-9]{0,19}$ && -z "$extra" ]] || exit 2
}
control() {
  compose run --rm --no-deps -T -e REP_PHASE6C_LAB=1 -e REP_DC_GUILD="$guild" -e REP_DC_CATEGORY="$category" -v "$PWD/scripts/phase6c1-control.mjs:/app/scripts/phase6c1-control.mjs:ro" tools node scripts/phase6c1-control.mjs "$@"
}
case "${1:-}" in
  setup)
    [[ "${2:-}" =~ ^[1-9][0-9]{0,19}$ && "${3:-}" =~ ^[1-9][0-9]{0,19}$ && "${4:-}" == LAB ]] || { echo 'Usage: dc:setup -- GUILD_ID CATEGORY_ID LAB' >&2; exit 2; }
    if [[ -e .env.phase6c ]]; then
      load_binding; [[ "$guild" == "$2" && "$category" == "$3" ]] || { echo 'Existing lab guild/category binding differs; do not reuse mappings across guilds.' >&2; exit 2; }
    else
      (umask 077; set -o noclobber; printf '%s %s\n' "$2" "$3" > .env.phase6c)
    fi
    load_binding; setup; control seed ;;
  status|disable) load_binding; control "$1" ;;
  step)
    load_binding
    [[ "${2:-}" =~ ^(role|text|voice)$ && "${3:-}" =~ ^(LAB|lost)$ ]] || { echo 'Usage: dc:step -- role|text|voice LAB [lost]' >&2; exit 2; }
    [[ "${3:-}" == LAB && ( -z "${4:-}" || "${4:-}" == lost ) ]] || exit 2
    echo "Disposable guild $guild, category $category. Do not use a production bot."
    read -r -p 'Type TEST to confirm: ' confirm </dev/tty; [[ "$confirm" == TEST ]] || exit 2
    read -r -s -p 'Test bot token: ' token </dev/tty; echo >&2
    # stdin only: never pass token as a command argument or persisted environment variable.
    if [[ "${4:-}" == lost ]]; then printf '%s' "$token" | control step "$2" lost; else printf '%s' "$token" | control step "$2"; fi
    unset token ;;
  test)
    project=rep-phase6c-test
    setup
    compose run --rm --no-deps -T -e REP_PHASE6C_TEST=1 tools node --test tests/integration/discord-intents.integration.mjs ;;
  test-down) project=rep-phase6c-test; compose --profile '*' down --remove-orphans ;;
  down) compose --profile '*' down --remove-orphans ;;
  *) echo 'Usage: phase6c1.sh setup|step|status|disable|test|test-down|down' >&2; exit 2 ;;
esac
