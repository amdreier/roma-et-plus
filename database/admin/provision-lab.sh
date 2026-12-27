#!/bin/sh
# Only invoked inside the isolated MySQL container. No password in argv or output.
set -eu
for secret in "$MYSQL_ROOT_PASSWORD" "$PHASE2_OWNER_PASSWORD" "$PHASE2_BACKEND_PASSWORD" "$PHASE2_WORKER_PASSWORD"; do
  case "$secret" in *[!0-9a-f]*) echo 'Invalid lab secret' >&2; exit 1;; esac
  [ "${#secret}" -eq 64 ] || exit 1
done
export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
case "${1:-}" in
  accounts)
    # New accounts have no grants until schema exists, except the dedicated schema owner.
    mysql --protocol=socket -uroot <<SQL
CREATE USER IF NOT EXISTS 'rep_owner'@'%' IDENTIFIED BY '$PHASE2_OWNER_PASSWORD';
CREATE USER IF NOT EXISTS 'rep_backend'@'%' IDENTIFIED BY '$PHASE2_BACKEND_PASSWORD';
CREATE USER IF NOT EXISTS 'rep_worker'@'%' IDENTIFIED BY '$PHASE2_WORKER_PASSWORD';
GRANT ALL PRIVILEGES ON repphase2test.* TO 'rep_owner'@'%';
SQL
    ;;
  grants)
    mysql --protocol=socket -uroot < /rep-admin/grants-lab.sql
    ;;
  *) echo 'Usage: provision-lab.sh accounts|grants' >&2; exit 2;;
esac
