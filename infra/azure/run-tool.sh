#!/usr/bin/env bash
# Runs one operator script next to the private database, then waits for it.
#   RG=rg-dp-staging infra/azure/run-tool.sh npm run tenant:create -w apps/api -- --slug ...
set -euo pipefail
: "${RG:?Set RG}"
[[ $# -gt 0 ]] || { echo 'Usage: RG=... run-tool.sh <command> [arguments]' >&2; exit 2; }
image="$(az containerapp job show -g "$RG" -n dp-migrate --query 'properties.template.containers[0].image' -o tsv)"
file="$(mktemp --suffix=.yaml)"
trap 'rm -f "$file"' EXIT
# JSON is valid YAML, and keeps every argument exactly as it was typed.
IMAGE="$image" node -e '
  console.log(JSON.stringify({ containers: [{
    name: "tools", image: process.env.IMAGE, command: process.argv.slice(1),
    env: [{ name: "MIGRATION_DATABASE_URL", secretRef: "migration-database-url" }],
    resources: { cpu: 0.5, memory: "1Gi" },
  }] }))' -- "$@" > "$file"
execution="$(az containerapp job start -g "$RG" -n dp-migrate --yaml "$file" --query name -o tsv)"
status=Running
for _ in $(seq 120); do
  status="$(az containerapp job execution show -g "$RG" -n dp-migrate --job-execution-name "$execution" --query properties.status -o tsv)"
  [[ "$status" == Running || "$status" == Processing ]] || break
  sleep 5
done
echo "$execution: $status"
[[ "$status" == Succeeded ]]
