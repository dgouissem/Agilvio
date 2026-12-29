#!/usr/bin/env bash
# Builds, migrates and deploys one version. Used by hand and by the pipeline.
#   RG=rg-dp-staging ENVIRONMENT=staging WEB_HOST=... API_HOST=... AUTH_HOST=... \
#   SMTP_HOST=... SMTP_USER=... MAIL_FROM=... infra/azure/release.sh
# Optional: TAG (default: the current commit), SKIP_BUILD=1 (images already in
# the registry, as for a rollback), BIND_CERTIFICATES=false (first run only),
# DB_SETUP=1 (first run, or new passwords: sets up the database roles),
# POSTGRES_SERVER (after a restore: the name of the restored server),
# EXTRA_PARAMETERS (a JSON parameter file with AI, GitHub or Jira settings, as @file.json).
set -euo pipefail
cd "$(dirname "$0")/../.."
for v in RG ENVIRONMENT WEB_HOST API_HOST AUTH_HOST SMTP_HOST SMTP_USER MAIL_FROM; do
  [[ -n "${!v:-}" ]] || { echo "Set $v" >&2; exit 2; }
done
TAG="${TAG:-$(git rev-parse --short=12 HEAD)}"
acr="$(az acr list -g "$RG" --query '[0].name' -o tsv)"
server="$acr.azurecr.io"

if [[ -z "${SKIP_BUILD:-}" ]]; then
  node scripts/production-realm.mjs
  docker build -f infra/docker/api.Dockerfile --target runtime -t "$server/dp-api:$TAG" .
  docker build -f infra/docker/api.Dockerfile --target tools -t "$server/dp-tools:$TAG" .
  docker build -f infra/docker/keycloak.Dockerfile -t "$server/dp-keycloak:$TAG" .
  docker build -f infra/docker/web.Dockerfile -t "$server/dp-web:$TAG" \
    --build-arg "API_ORIGIN=https://$API_HOST" --build-arg "AUTH_ORIGIN=https://$AUTH_HOST" .
  az acr login -n "$acr"
  for image in api tools keycloak web; do docker push -q "$server/dp-$image:$TAG"; done
fi

run_job() {
  local execution status
  execution="$(az containerapp job start -g "$RG" -n "$1" --query name -o tsv)"
  for _ in $(seq 120); do
    status="$(az containerapp job execution show -g "$RG" -n "$1" --job-execution-name "$execution" --query properties.status -o tsv)"
    case "$status" in
      Succeeded) echo "$1: done"; return 0 ;;
      Failed | Degraded | Stopped) echo "$1: $status ($execution). Read its logs." >&2; return 1 ;;
    esac
    sleep 5
  done
  echo "$1: no answer after 10 minutes" >&2
  return 1
}

az deployment group create -g "$RG" -n "jobs-$TAG" -f infra/azure/jobs.bicep \
  -p environmentName="$ENVIRONMENT" imageTag="$TAG" postgresName="${POSTGRES_SERVER:-}" -o none
[[ -z "${DB_SETUP:-}" ]] || run_job dp-db-setup
run_job dp-migrate

az deployment group create -g "$RG" -n "apps-$TAG" -f infra/azure/apps.bicep \
  -p environmentName="$ENVIRONMENT" imageTag="$TAG" webHost="$WEB_HOST" apiHost="$API_HOST" authHost="$AUTH_HOST" \
     smtpHost="$SMTP_HOST" smtpUser="$SMTP_USER" mailFrom="$MAIL_FROM" \
     bindCertificates="${BIND_CERTIFICATES:-true}" postgresName="${POSTGRES_SERVER:-}" \
  ${EXTRA_PARAMETERS:+-p "$EXTRA_PARAMETERS"} -o none

if [[ "${BIND_CERTIFICATES:-true}" == true ]]; then
  check() { curl -fsS -o /dev/null --retry 20 --retry-delay 6 --retry-all-errors "$1" && echo "ok $1"; }
  check "https://$AUTH_HOST/realms/delivery-platform/.well-known/openid-configuration"
  check "https://$API_HOST/api/v1/health"
  check "https://$WEB_HOST/healthz"
fi
echo "Deployed $TAG to $ENVIRONMENT"
