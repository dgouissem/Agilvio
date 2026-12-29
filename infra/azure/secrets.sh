#!/usr/bin/env bash
# Fills in the platform key vault, and lets each identity read its own secrets only.
#   RG=rg-dp-staging ENVIRONMENT=staging infra/azure/secrets.sh
# Safe to run again: secrets that exist are kept. Optional:
#   POSTGRES_SERVER    after a restore: the name of the restored server
#   EXTRA_API_SECRETS  names of secrets you added yourself for the API, such as "ai-api-key"
set -euo pipefail
: "${RG:?Set RG}" "${ENVIRONMENT:?Set ENVIRONMENT}"
short=stag
[[ "$ENVIRONMENT" == production ]] && short=prod
vault="$(az keyvault list -g "$RG" --query "[?contains(name, '-p-')].name | [0]" -o tsv)"
vault_id="$(az keyvault show -g "$RG" -n "$vault" --query id -o tsv)"
server="${POSTGRES_SERVER:-$(az postgres flexible-server list -g "$RG" --query '[0].name' -o tsv)}"
host="$(az postgres flexible-server show -g "$RG" -n "$server" --query fullyQualifiedDomainName -o tsv)"

exists() { [[ -n "$(az keyvault secret list --vault-name "$vault" --query "[?name=='$1'].name" -o tsv)" ]]; }
get() { az keyvault secret show --vault-name "$vault" -n "$1" --query value -o tsv; }
# The value goes through a pipe, so it never shows in the list of processes.
put() { az keyvault secret set --vault-name "$vault" -n "$1" --encoding utf-8 --file <(printf '%s' "$2") -o none && echo "set      $1"; }
new_password() { printf 'Dp1-%s' "$(openssl rand -hex 24)"; }

for name in dp-owner-password dp-api-password dp-keycloak-password keycloak-bootstrap-password keycloak-admin-client-secret; do
  if exists "$name"; then echo "kept     $name"; else put "$name" "$(new_password)"; fi
done
if exists smtp-password; then echo "kept     smtp-password"; else
  read -rsp 'Password of the SMTP account: ' smtp && echo
  put smtp-password "$smtp"
fi
tls='sslmode=verify-full'
put database-url "postgresql://dp_api:$(get dp-api-password)@$host:5432/delivery_platform?$tls"
put migration-database-url "postgresql://dp_owner:$(get dp-owner-password)@$host:5432/delivery_platform?$tls&sslaccept=strict"

allow() { # identity, secrets
  local principal name
  principal="$(az identity show -g "$RG" -n "id-dp-$short-$1" --query principalId -o tsv)"
  shift
  for name in "$@"; do
    az role assignment create --assignee-object-id "$principal" --assignee-principal-type ServicePrincipal \
      --role 'Key Vault Secrets User' --scope "$vault_id/secrets/$name" -o none
  done
}
allow ops postgres-admin-password dp-owner-password dp-api-password dp-keycloak-password migration-database-url
allow keycloak dp-keycloak-password keycloak-bootstrap-password keycloak-admin-client-secret smtp-password
read -ra extra <<<"${EXTRA_API_SECRETS:-}"
allow api database-url keycloak-admin-client-secret smtp-password "${extra[@]}"
allow data migration-database-url keycloak-admin-client-secret "${extra[@]}"
echo "Vault $vault is ready"
