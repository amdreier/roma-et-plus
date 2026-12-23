#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
while IFS= read -r -d '' file; do
  php -l "$file"
done < <(find apps/frontend tests -name '*.php' -print0)
