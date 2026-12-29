#!/usr/bin/env bash
# Runs one operator script next to the private database, then waits for it.
#   RG=rg-dp-staging infra/azure/run-tool.sh npm run tenant:create -w apps/api -- --slug ...
# JOB=dp-company-data: for a company's export or erasure, which also needs the
# files, Keycloak and the companies' secrets.
set -euo pipefail
: "${RG:?Set RG}"
JOB="${JOB:-dp-migrate}"
[[ $# -gt 0 ]] || { echo 'Usage: RG=... run-tool.sh <command> [arguments]' >&2; exit 2; }
file="$(mktemp --suffix=.yaml)"
trap 'rm -f "$file"' EXIT
# The job's own container (image, settings, names of its secrets) with another
# command. JSON is valid YAML, and keeps every argument exactly as it was typed.
az containerapp job show -g "$RG" -n "$JOB" --query 'properties.template.containers[0]' -o json \
  | node -e '
      const { name, image, env, resources } = JSON.parse(require("fs").readFileSync(0, "utf8"));
      const { cpu, memory } = resources;
      console.log(JSON.stringify({ containers: [{ name, image, env, resources: { cpu, memory }, command: process.argv.slice(1) }] }))
    ' -- "$@" > "$file"
execution="$(az containerapp job start -g "$RG" -n "$JOB" --yaml "$file" --query name -o tsv)"
status=Running
for _ in $(seq 720); do
  status="$(az containerapp job execution show -g "$RG" -n "$JOB" --job-execution-name "$execution" --query properties.status -o tsv)"
  [[ "$status" == Running || "$status" == Processing ]] || break
  sleep 5
done
echo "$execution: $status"
[[ "$status" == Succeeded ]]
