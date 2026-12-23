#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
base=http://127.0.0.1:8080
curl -fsS "$base/health/live" | grep -F '"status":"ok"'
curl -fsS "$base/health/ready" | grep -F '"mode":"scaffold"'
curl -fsS "$base/" | grep -F 'Backend: connected'
# Prove the private backend rejects unauthenticated requests; use the container network.
docker compose exec -T backend node -e 'fetch("http://127.0.0.1:8080/server/status").then(r=>{if(r.status!==401)throw Error("Expected 401"); console.log("Private API authentication: OK")}).catch(()=>process.exit(1))'
docker compose exec -T backend node apps/backend/dist/cli.js nation --help
printf 'Phase 1 smoke checks passed.
'
