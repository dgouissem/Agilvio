# Deploy to Microsoft Azure

This guide takes you from an empty Azure subscription to a running platform with HTTPS, private database, backups and a deployment pipeline. Do it first for **staging**, then again for **production**: the steps are the same, only the names change. Allow half a day the first time.

> **How this guide was checked (28 December 2026).** The templates compile without a warning, the scripts and the pipeline pass their checkers, and each `az` command's options were compared with Azure CLI 2.94.1. The four images were built and run together with verified database TLS, HTTPS sign-in and the strict page policy. **Nothing was created in a real Azure subscription**, so expect small surprises on the first staging deployment: quotas, permissions, waiting times.

**On this page:** [Result](#1-what-you-will-have) · [Prepare](#2-prepare) · [Files](#3-add-the-deployment-files) · [Foundation](#4-create-the-foundation) · [Secrets](#5-secrets) · [DNS](#6-domain-names) · [Deploy](#7-first-deployment) · [First company](#8-first-administrator-and-first-company) · [Pipeline](#9-pipeline) · [Monitoring](#10-logs-alerts-and-budget) · [Rollback and recovery](#11-rollback-and-recovery) · [Scaling and cost](#12-scaling-and-cost) · [Security](#13-security) · [Problems](#14-problems) · [All the files](#15-all-the-files)

## 1. What you will have

```mermaid
flowchart TB
  U[Browser] -- HTTPS --> WEB & API & KC
  U -- "5-minute download links" --> ST
  subgraph rg["Resource group, France Central"]
    subgraph vnet[Virtual network 10.20.0.0/16]
      subgraph cae["Container Apps environment (apps subnet)"]
        WEB[dp-web]
        API[dp-api]
        KC[dp-keycloak]
        JOBS["jobs: dp-db-setup, dp-migrate"]
      end
      PG[("PostgreSQL 16\nprivate subnet")]
    end
    ST[(Blob Storage + Defender)]
    KV1[Key Vault: platform]
    KV2[Key Vault: companies]
    ACR[Container Registry]
    LOG[Log Analytics]
  end
  API & KC & JOBS --> PG
  API --> ST & KV2
  API & KC & JOBS -. secrets .-> KV1
  cae -. images .-> ACR
  cae -. logs .-> LOG
  API & KC --> SMTP[SMTP provider]
```

**Which services, and why:**

| Service | Decision | Reason |
|---|---|---|
| **Container Apps** | **Yes** | Runs the three containers and the migration job, with HTTPS certificates, health checks, scaling and no servers to patch |
| **Container Registry** (Basic) | **Yes** | Private place for the images, read with identities instead of passwords |
| **Azure Database for PostgreSQL**, flexible server 16 | **Yes** | Managed backups, updates and optional standby server. Private address only |
| **Blob Storage** with **Defender** | **Yes** | The code needs both: attachments open only after the scan |
| **Key Vault** (two) | **Yes** | One for the platform's own secrets, one that the API writes the companies' secrets to |
| **Virtual Network** | **Yes** | Keeps the database off the internet |
| **Azure Monitor**, Log Analytics | **Yes** | Logs of all containers, metrics, alerts |
| **Azure DNS** | Optional | Any DNS provider works |
| Application Insights | Not yet | The code sends it nothing. Useful after adding OpenTelemetry |
| App Service | No | It could run the containers, but migrations next to a private database need more parts |
| Virtual Machines | No | You would patch and watch servers yourself |
| AKS (Kubernetes) | No | Its power is not needed for three containers, and it costs time every week. The same images run there if that changes |
| Front Door, Application Gateway | Not yet | Add one when you need a web application firewall or several regions |

The names below use `staging`. Its short form in resource names is `stag`, and `prod` for production.

## 2. Prepare

**Accounts and things only a person can get:**

| Need | Detail |
|---|---|
| Azure subscription | With a payment method. Best: one subscription per environment, or at least one resource group each |
| Role **Owner** on it | The templates give rights to identities, which Contributor can't do |
| A domain name | You must be able to add DNS records. This guide uses `app.`, `api.` and `auth.example.com` for production, and `app.staging.`, `api.staging.` and `auth.staging.example.com` for staging |
| An SMTP provider | Server, user, password, and a verified sender address. Port 587 with STARTTLS |
| Rights on GitHub | Admin of the repository, for the pipeline |

**On your computer** (Linux, or WSL on Windows; the scripts need `bash`): Git, Node 22, Docker, OpenSSL and Azure CLI.

```bash
curl -fsSL https://aka.ms/InstallAzureCLIDeb -o /tmp/az.sh && less /tmp/az.sh && sudo bash /tmp/az.sh
az version                                  # azure-cli 2.80 or later
az bicep upgrade && az bicep version        # Bicep CLI version 0.40 or later
az login                                    # opens the browser
az account set --subscription "<SUBSCRIPTION_NAME_OR_ID>"
az account show --query '{name:name, id:id, tenant:tenantId}' -o table
```

**Turn on the services in the subscription** (once; takes a few minutes):

```bash
for p in App OperationalInsights ContainerRegistry KeyVault Storage DBforPostgreSQL Network ManagedIdentity Security Insights Consumption; do
  az provider register --namespace "Microsoft.$p" --wait && echo "Microsoft.$p ready"
done
```

**Settings for this terminal.** Keep them in a file outside the repository, such as `~/dp-staging.sh`, and run `source ~/dp-staging.sh` in each new terminal. It holds no secret.

```bash
export ENVIRONMENT=staging
export RG=rg-dp-staging
export LOCATION=francecentral
export WEB_HOST=app.staging.example.com
export API_HOST=api.staging.example.com
export AUTH_HOST=auth.staging.example.com
export SMTP_HOST=<SMTP_HOST>
export SMTP_USER=<SMTP_USER>
export MAIL_FROM=no-reply@example.com
```

## 3. Add the deployment files

All files are at the [end of this page](#15-all-the-files). This writes them into the repository:

```bash
cat > /tmp/extract-files.mjs <<'EOF'
// Writes every block that follows a "<!-- file: path -->" line into the repository.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const text = readFileSync(process.argv[2], 'utf8').replace(/\r\n/g, '\n');
for (const [, path, body] of text.matchAll(/<!-- file: (\S+) -->\n+```\w*\n([\s\S]*?)\n```\n/g)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body + '\n');
  console.log('wrote', path);
}
EOF
```

```bash
# From the root of the repository:
node /tmp/extract-files.mjs documentation/development-deployment/deployment/01-azure-deployment.md
chmod +x infra/azure/*.sh
echo 'infra/keycloak/production/' >> .gitignore      # made again at each build
git status --short
```

Expected: 15 lines that start with `wrote`.

| File | What it does |
|---|---|
| `.dockerignore`, `infra/docker/*` | The images: API, tools (migrations), web app, Keycloak |
| `scripts/production-realm.mjs` | Makes the production sign-in realm from the development one: no test users, no development secret |
| `infra/postgres/production-roles.sql` | Database roles and databases |
| `infra/azure/platform.bicep` | Foundation: network, registry, identities, vaults, storage, database |
| `infra/azure/secrets.sh` | Creates the secrets, and lets each identity read its own only |
| `infra/azure/jobs.bicep`, `apps.bicep` | The jobs, then the three apps |
| `infra/azure/release.sh` | Build, push, migrate, deploy, check. Used by you and by the pipeline |
| `infra/azure/run-tool.sh` | Runs an operator script next to the private database |
| `infra/azure/monitoring.bicep` | Alerts by email, and a budget |
| `.github/workflows/deploy-azure.yml` | The pipeline |

Commit them on a branch and have them reviewed like any other code. They contain no secret.

## 4. Create the foundation

```bash
az group create -n "$RG" -l "$LOCATION" --tags application=delivery-platform environment="$ENVIRONMENT" -o table

PG_ADMIN_PASSWORD="Dp1-$(openssl rand -hex 24)"     # stays in this terminal until step 5
ADMIN_ID="$(az ad signed-in-user show --query id -o tsv)"

# Look at what would be created, without creating it:
az deployment group what-if -g "$RG" -f infra/azure/platform.bicep \
  -p environmentName="$ENVIRONMENT" postgresAdminPassword="$PG_ADMIN_PASSWORD" vaultAdminObjectId="$ADMIN_ID"

# Create it (10 to 20 minutes):
az deployment group create -g "$RG" -n platform -f infra/azure/platform.bicep \
  -p environmentName="$ENVIRONMENT" postgresAdminPassword="$PG_ADMIN_PASSWORD" vaultAdminObjectId="$ADMIN_ID" \
  --query '{state:properties.provisioningState, outputs:properties.outputs}'
```

Expected: `"state": "Succeeded"` and six outputs. Keep `appsDomain` and `domainVerificationId` for step 6.

**For production**, add a standby server and more power:

```bash
  -p postgresHighAvailability=true postgresSku='{"name":"Standard_D2ds_v5","tier":"GeneralPurpose"}'
```

A pilot can start without it: the database is then unavailable for some minutes if its machine fails, and nothing is lost.

**To change the foundation later**, run the same command again with the same parameters and the password from the vault: `postgresAdminPassword="$(az keyvault secret show --vault-name "$VAULT" -n postgres-admin-password --query value -o tsv)"`. Run `what-if` first.

**Check:**

```bash
az resource list -g "$RG" --query '[].{type:type, name:name}' -o table
az postgres flexible-server list -g "$RG" --query '[].{name:name, state:state, version:version, public:network.publicNetworkAccess}' -o table
# Ready, 16, Disabled
```

**Network and firewall, as created:**

| From | To | Allowed |
|---|---|---|
| Internet | The three apps | HTTPS 443; HTTP is redirected |
| Apps subnet `10.20.0.0/26` | PostgreSQL subnet, port 5432 | Yes |
| Anything else | PostgreSQL | No: private address, and a network rule |
| Internet | Blob Storage | HTTPS with a signed link or an identity. No anonymous access, no account key |
| Apps | Internet | Yes: SMTP, Azure DevOps, Jira, GitHub, the AI provider |

## 5. Secrets

First the database administrator's password, then the script for everything else:

```bash
VAULT="$(az deployment group show -g "$RG" -n platform --query properties.outputs.platformVaultName.value -o tsv)"
az keyvault secret set --vault-name "$VAULT" -n postgres-admin-password --encoding utf-8 --file <(printf %s "$PG_ADMIN_PASSWORD") -o none
unset PG_ADMIN_PASSWORD
infra/azure/secrets.sh
```

It asks for the SMTP password. Expected: a line `set` per secret, then `Vault kv-dp-stag-p-... is ready`.

> `Forbidden` right after step 4 means that your new right on the vault is not active yet. Wait five minutes and run it again.

| Secret | Who reads it |
|---|---|
| `postgres-admin-password`, `dp-owner-password`, `dp-api-password`, `migration-database-url` | The jobs' identity |
| `dp-keycloak-password` | The jobs' identity and Keycloak |
| `database-url` | The API |
| `keycloak-admin-client-secret`, `smtp-password` | The API and Keycloak |
| `keycloak-bootstrap-password` | Keycloak, for the first administrator |

No secret is in the repository, in GitHub or in a template. Settings that are not secret are in `apps.bicep`, and differ per environment through the parameters of `release.sh`.

**Load PostgreSQL's image** for the database set-up job into your registry:

```bash
ACR="$(az acr list -g "$RG" --query '[0].name' -o tsv)"
az acr import -n "$ACR" --source docker.io/library/postgres:16 --image postgres:16
az acr repository show-tags -n "$ACR" --repository postgres -o tsv     # 16
```

If Docker Hub refuses because of its download limit, add `-u <DOCKER_HUB_USER> -p <DOCKER_HUB_ACCESS_TOKEN>`.

## 6. Domain names

```bash
az deployment group show -g "$RG" -n platform \
  --query 'properties.outputs.{domain:appsDomain.value, verification:domainVerificationId.value}' -o yaml
```

At your DNS provider, add six records with these two values:

| Type | Name | Value |
|---|---|---|
| CNAME | `app.staging` | `dp-web.<domain>` |
| CNAME | `api.staging` | `dp-api.<domain>` |
| CNAME | `auth.staging` | `dp-keycloak.<domain>` |
| TXT | `asuid.app.staging` | `<verification>` |
| TXT | `asuid.api.staging` | `<verification>` |
| TXT | `asuid.auth.staging` | `<verification>` |

- Use subdomains, not the bare `example.com`: a CNAME is not possible there.
- If the domain has CAA records, allow `digicert.com`, who issues Azure's certificates.
- Leave a DNS provider's own proxy off (Cloudflare's orange cloud, for example).

```bash
for h in "$WEB_HOST" "$API_HOST" "$AUTH_HOST"; do dig +short CNAME "$h"; dig +short TXT "asuid.$h"; done
```

Wait until all six answers appear, from minutes to an hour.

**With Azure DNS instead:** `az network dns zone create -g "$RG" -n example.com`, give the four name servers it shows to your registrar, then use `az network dns record-set cname set-record` and `az network dns record-set txt add-record`.

## 7. First deployment

**First run**: builds the images, creates the database roles and tables, starts the apps and registers the addresses, still without certificates:

```bash
DB_SETUP=1 BIND_CERTIFICATES=false infra/azure/release.sh
```

Expected, after 10 to 20 minutes:

```text
Wrote infra/keycloak/production/realm-delivery-platform.json
dp-db-setup: done
dp-migrate: done
Deployed 1a2b3c4d5e6f to staging
```

**Second run**: asks Azure for the three free certificates and turns HTTPS on for your addresses. They renew by themselves.

```bash
SKIP_BUILD=1 infra/azure/release.sh
```

Expected, after 5 to 20 minutes:

```text
ok https://auth.staging.example.com/realms/delivery-platform/.well-known/openid-configuration
ok https://api.staging.example.com/api/v1/health
ok https://app.staging.example.com/healthz
Deployed 1a2b3c4d5e6f to staging
```

**What `release.sh` does each time:**

1. Makes the production realm, builds the four images and pushes them with the commit as tag.
2. Points the jobs to the new images, and runs `dp-migrate`. If a migration fails, it stops here and the old version goes on running.
3. Deploys the three apps. Azure starts the new containers, waits for their health checks, then moves the traffic.
4. Calls the three public addresses.

The web image contains its environment's addresses. Never deploy a staging image to production: run `release.sh` with production's settings, from the same commit.

**No Docker on your computer?** Replace each build and push with `az acr build -r "$ACR" -t dp-api:<TAG> -f infra/docker/api.Dockerfile --target runtime .` and so on, then run `SKIP_BUILD=1`.

**Health checks:**

| App | Address | Fails when |
|---|---|---|
| API | `/api/v1/health` | The process doesn't answer. It does **not** test the database |
| Keycloak | `/health/started`, `/health/ready`, `/health/live` on port 9000, not public | Not started, or no database |
| Web | `/healthz` | Nginx doesn't answer |

```bash
for a in dp-web dp-api dp-keycloak; do
  az containerapp revision list -g "$RG" -n $a --query '[].{revision:name, active:properties.active, health:properties.healthState, replicas:properties.replicas}' -o table
done
```

## 8. First administrator and first company

1. **Your own Keycloak administrator.** Open `https://<AUTH_HOST>/admin/`. Sign in as `bootstrap-admin`, with this password:

   ```bash
   az keyvault secret show --vault-name "$VAULT" -n keycloak-bootstrap-password --query value -o tsv
   ```

   In the realm **master**: *Users > Create new user*, then *Credentials > Set password*, then *Role mapping > Assign role > Realm roles > admin*. Under *Required user actions*, choose **Configure OTP**, for a second factor.
2. Sign out, sign in as the new administrator, and **delete `bootstrap-admin`**. Keycloak doesn't create it again, because the realm exists.
3. **The first company:**

   ```bash
   infra/azure/run-tool.sh npm run tenant:create -w apps/api -- \
     --slug acme-bank --name "Acme Bank" --admin-email <ADMIN_EMAIL> --admin-name "<ADMIN_NAME>" --language en
   # dp-migrate-xxxxxxx: Succeeded
   ```

4. **The first person's account.** The script creates the person in the platform, not in Keycloak. In the realm **delivery-platform**: *Users > Create new user* with the same email, turn on *Email verified*, then *Credentials > Credential reset* with *Update Password*. They receive an email, which also proves that SMTP works.
5. That person signs in at `https://<WEB_HOST>` and invites the others from the platform.

**Test before you invite anyone:** sign in, create a business request, attach a small PDF, wait until its scan is finished, download it, and invite a second address of yours. That covers the database, storage, Defender, email and sign-in.

**AI, GitHub and Jira settings.** They are optional. Put the secrets in the platform vault, and the rest in a small file such as `infra/azure/extra.staging.json`:

```json
{
  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#",
  "contentVersion": "1.0.0.0",
  "parameters": {
    "aiProvider": { "value": "mistral" },
    "extraApiSettings": { "value": [{ "name": "AI_MODEL", "value": "<MODEL_NAME>" }] },
    "extraApiSecrets": { "value": [{ "name": "AI_API_KEY", "secret": "ai-api-key" }] }
  }
}
```

```bash
read -rsp 'AI key: ' K && az keyvault secret set --vault-name "$VAULT" -n ai-api-key --file <(printf %s "$K") -o none; unset K
EXTRA_API_SECRETS="ai-api-key" infra/azure/secrets.sh
EXTRA_PARAMETERS=@infra/azure/extra.staging.json SKIP_BUILD=1 infra/azure/release.sh
```

Give `EXTRA_PARAMETERS` at each release; without it, the settings disappear. All names are in the [settings reference](../architecture/01-application-architecture.md#settings-reference).

## 9. Pipeline

GitHub signs in to Azure with a short-lived token (OpenID Connect), so no password is stored in GitHub.

```bash
OWNER=dgouissem; REPO=agilvio
# Repositories created after 15 July 2026, like this one, are named with their numbers too:
read -r OWNER_ID REPO_ID < <(curl -fsS "https://api.github.com/repos/$OWNER/$REPO" | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(r.owner.id,r.id)')
SUBJECT="repo:$OWNER@$OWNER_ID/$REPO@$REPO_ID:environment:$ENVIRONMENT"; echo "$SUBJECT"
APP_ID="$(az ad app create --display-name "dp-deploy-$ENVIRONMENT" --query appId -o tsv)"
az ad sp create --id "$APP_ID" -o none
az ad app federated-credential create --id "$APP_ID" --parameters "{
  \"name\": \"github-$ENVIRONMENT\",
  \"issuer\": \"https://token.actions.githubusercontent.com\",
  \"subject\": \"$SUBJECT\",
  \"audiences\": [\"api://AzureADTokenExchange\"]
}"
az role assignment create --assignee "$APP_ID" --role Contributor --scope "$(az group show -n "$RG" --query id -o tsv)" -o none
echo "AZURE_CLIENT_ID=$APP_ID"
az account show --query '{AZURE_TENANT_ID:tenantId, AZURE_SUBSCRIPTION_ID:id}' -o yaml
```

GitHub shows this form for branches; for environments we followed the same pattern. If sign-in fails, the error shows the right subject. If the repository becomes private, `curl` needs a token; the two numbers stay the same. [GitHub's explanation](https://docs.github.com/en/actions/reference/security/oidc).

*Contributor* on the resource group can deploy, but can't give rights to anyone or read the secrets in the vaults.

**In GitHub**, *Settings > Environments*, create `staging` and `production`:

- **Variables** (not secrets): `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `WEB_HOST`, `API_HOST`, `AUTH_HOST`, `SMTP_HOST`, `SMTP_USER`, `MAIL_FROM`. When you use them: `EXTRA_PARAMETERS`, `POSTGRES_SERVER`.
- **For `production`**: *Required reviewers*, and *Deployment branches* limited to `main`.

**To deploy:** *Actions > Deploy to Azure > Run workflow*. The workflow file must be on the default branch before the button appears. The path to production:

```mermaid
flowchart LR
  PR[Pull request] --> CI[CI: tests, licences, vulnerabilities] --> M[Merge to main]
  M --> S[Deploy: staging] --> T[Check by hand] --> A{Reviewer approves} --> P[Deploy: production, same commit]
```

## 10. Logs, alerts and budget

**Live logs:**

```bash
az containerapp logs show -g "$RG" -n dp-api --follow --format text
az containerapp logs show -g "$RG" -n dp-keycloak --type system --tail 50     # starts, stops, failed health checks
```

**Older logs, and those of the jobs** (they arrive after a few minutes, and stay for 30 days):

```bash
az extension add --name log-analytics --upgrade
WS="$(az monitor log-analytics workspace list -g "$RG" --query '[0].customerId' -o tsv)"
az monitor log-analytics query -w "$WS" -o table --analytics-query '
ContainerAppConsoleLogs_CL
| where TimeGenerated > ago(1h)
| where ContainerAppName_s == "dp-api" and Log_s has_any ("ERROR", "WARN")
| project TimeGenerated, Log_s | order by TimeGenerated desc | take 50'
```

For a job, replace the third line with `| where ContainerGroupName_s startswith "dp-migrate"`.

**Alerts and budget**, once per environment:

```bash
az deployment group create -g "$RG" -n monitoring -f infra/azure/monitoring.bicep -o none \
  -p environmentName="$ENVIRONMENT" alertEmail=<OPERATORS_EMAIL> monthlyBudget=300 budgetStart="$(date +%Y-%m-01)"
az monitor metrics alert list -g "$RG" --query '[].{name:name, enabled:enabled}' -o table     # six alerts
```

You get an email when the API answers with errors, when the API, Keycloak or PostgreSQL stops, when the database is full or busy, and when the budget reaches 80%. A budget warns; it doesn't stop anything.

**From outside:** let an uptime service call `https://<API_HOST>/api/v1/health` and `https://<AUTH_HOST>/realms/delivery-platform/.well-known/openid-configuration` each minute. An alert inside Azure can't see a DNS or certificate problem.

**Debugging on staging:**

```bash
az containerapp exec -g "$RG" -n dp-api --command sh                 # a shell in the container
az containerapp show -g "$RG" -n dp-api --query 'properties.template.containers[0].env[].{name:name, value:value, secret:secretRef}' -o table
az containerapp revision restart -g "$RG" -n dp-api --revision "$(az containerapp show -g "$RG" -n dp-api --query properties.latestRevisionName -o tsv)"
```

Don't open the Node debugger there. Reproduce the problem locally with the same commit.

## 11. Rollback and recovery

**Go back to the version before** (about 5 minutes):

```bash
az acr repository show-tags -n "$ACR" --repository dp-api --orderby time_desc --top 5 -o tsv
TAG=<PREVIOUS_TAG> SKIP_BUILD=1 infra/azure/release.sh
```

In GitHub: *Run workflow* with `rollback_tag`. Migrations are not undone, so each one must also work with the version before it. If one doesn't, write a new migration that repairs it.

**Backups:**

| What | How | Kept |
|---|---|---|
| Both databases | Automatic, to any second (point-in-time restore) | 7 days in staging, 35 in production |
| Attachments | Three zones; deleted files can be brought back | 14 days |
| Secrets | Key Vault soft delete and purge protection | 90 days |
| Everything else | Rebuilt from the repository | |

**Restore the database** to a moment before the damage. Azure always creates a new server, and the old one stays:

```bash
OLD="$(az postgres flexible-server list -g "$RG" --query '[0].name' -o tsv)"
export POSTGRES_SERVER="$OLD-r1"
S=stag      # prod for production
az postgres flexible-server restore -g "$RG" -n "$POSTGRES_SERVER" --source-server "$OLD" \
  --restore-time "2027-01-15T09:30:00Z" \
  --vnet "vnet-dp-$S" --subnet postgres --private-dns-zone "dp-$S.private.postgres.database.azure.com" --yes
infra/azure/secrets.sh                      # writes the new address in the two database URLs
SKIP_BUILD=1 infra/azure/release.sh         # points the jobs, the API and Keycloak to it
```

Then set the `POSTGRES_SERVER` variable in GitHub, check the platform, and delete the old server when you no longer need it. Attachments are not taken back in time: a file added after that moment stays in storage without being listed.

**Practise this on staging** before the first customer, and each quarter. Note the time it takes: that is your real recovery time.

**Loss of the whole region:** not covered automatically. Turn on `geoRedundantBackup` **when the server is created** (it can't be added later), and accept that copies of the data then lie in Azure's paired region. Then recreate the environment there with this guide. For a pilot in Paris with three-zone storage, we recommend accepting this risk in writing. Details in [Backup and recovery](../operations/04-backup-and-recovery.md).

## 12. Scaling and cost

| Part | Starts with | To grow |
|---|---|---|
| Web | 1 copy (2 in production), up to 3 | `maxReplicas` |
| API | 1 copy (2 in production), up to 3 | `maxReplicas`. **Never 0**: background jobs run in it |
| Keycloak | 1 copy | More memory first. Several copies need `KC_CACHE` removed from the Dockerfile and a test of how they find each other |
| PostgreSQL | B2s, 32 GB, storage grows by itself | `postgresSku`. Watch the connections: each API copy opens its own |

**Cost.** Live prices could not be read for this guide. The project's own estimate, from list prices of October and November 2026, is **EUR 200 to 290 per month for a pilot** and EUR 900 to 1,300 for about 20 companies and 1,000 users. Recalculate with the [Azure calculator](https://azure.microsoft.com/pricing/calculator/) before you decide. The database and the containers that always run are the largest parts.

**To spend less on staging**, stop it when nobody uses it:

```bash
az postgres flexible-server stop -g "$RG" -n "$OLD"      # Azure starts it again after 7 days
```

## 13. Security

- **Rights.** Each container has its own identity. The API can't read the database owner's password; the web app can read no secret at all.
- **Database TLS.** Connections check the server's certificate (`verify-full`), for the API, the migrations and Keycloak.
- **Keycloak's console is reachable from the internet** at `/admin/`, because Container Apps can't limit one path. Use a long password and a second factor, keep few administrators, and put Front Door or Application Gateway in front if your policy asks for more.
- **People.** Give operators *Reader* on the resource group, and *Owner* only for the time of a change, with Privileged Identity Management if you have it.
- **Scans.** CI checks packages at each pull request. Scan the images before production: `docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:<VERSION> image --severity HIGH,CRITICAL <REGISTRY>.azurecr.io/dp-api:<TAG>`.
- **Changing secrets**, and everything else: [Security and hardening](../operations/03-security-and-hardening.md).

## 14. Problems

| What you see | Why | What to do |
|---|---|---|
| `LocationIsOfferRestricted`, `SkuNotAvailable` | Your subscription can't create that database size in the region | Ask for quota in the portal, or choose another `postgresSku` |
| `AuthorizationFailed ... roleAssignments/write` | You are Contributor, not Owner | Ask for Owner on the resource group |
| `InvalidCustomHostNameValidation` | The TXT or CNAME record is not visible yet | The `dig` line of [step 6](#6-domain-names), then run again |
| The certificate stays `Pending` | CNAME through a proxy, or a CAA record | [Step 6](#6-domain-names); `az containerapp env certificate list -g "$RG" -n cae-dp-stag -m -o table` |
| `dp-db-setup: Failed` | A secret could not be read, or the database is still starting | Its logs, [step 10](#10-logs-alerts-and-budget); run `DB_SETUP=1` again |
| `P1000: Authentication failed` in `dp-migrate` | A password changed in the vault, not in the database | Run with `DB_SETUP=1`: it sets the passwords again |
| `unable to get secret` on an app | The identity lacks the right on that secret | `secrets.sh` again, wait five minutes |
| API: `Not allowed in production: ...` | A development value is set | Read the names in the message |
| Sign-in: *Invalid redirect uri* | `WEB_HOST` was different when the realm was imported | Keycloak > delivery-platform > Clients > `delivery-platform-web`: correct the two addresses |
| Sign-in works, then every page says 401 | `AUTH_HOST` differs between the web image and the API | Build again with the right settings |
| Attachments stay "being checked" | Defender is not on, or not finished | Portal > storage account > Microsoft Defender for Cloud |
| Pipeline: `AADSTS700213`, no matching federated identity | The subject is not exactly what GitHub sends | The error shows the subject that was sent: put it in the federated credential, [step 9](#9-pipeline) |
| No emails | Wrong SMTP values, or an unverified sender | Realm settings > Email > *Test connection* |

More in [Troubleshooting](../operations/01-troubleshooting.md).

**Remove an environment completely** (this deletes its data): `az group delete -n rg-dp-staging`. The vaults stay recoverable for 90 days, and their names can't be used again until then.

## References

- [Container Apps: networks](https://learn.microsoft.com/azure/container-apps/custom-virtual-networks), [secrets](https://learn.microsoft.com/azure/container-apps/manage-secrets), [jobs](https://learn.microsoft.com/azure/container-apps/jobs), [certificates](https://learn.microsoft.com/azure/container-apps/custom-domains-managed-certificates), [reliability](https://learn.microsoft.com/azure/reliability/reliability-container-apps)
- [PostgreSQL flexible server: private access](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-networking-private), [backup and restore](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-backup-restore)
- [Key Vault rights](https://learn.microsoft.com/azure/key-vault/general/rbac-guide) · [Defender for Storage](https://learn.microsoft.com/azure/defender-for-cloud/defender-for-storage-introduction) · [GitHub to Azure without a password](https://docs.github.com/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure) · [Keycloak in containers](https://www.keycloak.org/server/containers)

## 15. All the files

The `<!-- file: ... -->` line above each block (visible in the source of this page) is what the script of [step 3](#3-add-the-deployment-files) looks for.

### Images

**`.dockerignore`**

<!-- file: .dockerignore -->
```text
.git
.github
**/node_modules
**/dist
**/.angular
**/coverage
**/.data
**/.env
**/.env.*
apps/api/src/generated
apps/api/blind-test-run
documentation
docs
*.log
*-export
```

**`infra/docker/api.Dockerfile`**

<!-- file: infra/docker/api.Dockerfile -->
```dockerfile
# Build context: the repository root.
#   docker build -f infra/docker/api.Dockerfile --target runtime -t dp-api:local .
#   docker build -f infra/docker/api.Dockerfile --target tools   -t dp-tools:local .

# --- all dependencies, compiled API, migrations and operator scripts ----------
# Based on the full Debian image: the Prisma migration engine needs OpenSSL.
FROM node:22-bookworm AS tools
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
# The web package.json is needed for the lock file to match the workspaces.
COPY apps/web/package.json apps/web/
RUN npm ci -w apps/api --include-workspace-root --no-audit --no-fund
COPY apps/api apps/api
RUN npm run build -w apps/api && chown -R node:node /app/apps/api
USER node
# Default command: apply every pending migration, then stop.
CMD ["npm", "run", "db:migrate"]

# --- production dependencies only ---------------------------------------------
FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# --ignore-scripts: the postinstall step (prisma generate) needs a dev package;
# the generated client is copied in compiled form below.
RUN npm ci -w apps/api --omit=dev --ignore-scripts --no-audit --no-fund

# --- what runs in staging and production --------------------------------------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=tools /app/apps/api/package.json apps/api/
COPY --from=tools /app/apps/api/dist apps/api/dist
# Read at run time by src/ai/prompts.ts, next to dist/.
COPY --from=tools /app/apps/api/prompts apps/api/prompts
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# node is started directly (no npm), so it receives SIGTERM and stops cleanly.
CMD ["node", "--enable-source-maps", "dist/main.js"]
```

**`infra/docker/web.Dockerfile`**

<!-- file: infra/docker/web.Dockerfile -->
```dockerfile
# Build context: the repository root. The addresses are compiled into the
# JavaScript, so build one web image per environment.
#   docker build -f infra/docker/web.Dockerfile \
#     --build-arg API_ORIGIN=https://api.example.com \
#     --build-arg AUTH_ORIGIN=https://auth.example.com -t dp-web:local .
FROM node:22-bookworm-slim AS build
ARG API_ORIGIN
ARG AUTH_ORIGIN
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
# --ignore-scripts: only the API has a postinstall step the web app doesn't need.
RUN npm ci -w apps/web --ignore-scripts --no-audit --no-fund
COPY apps/web apps/web
# 1. Point the app at this environment (apps/web/src/app/app-settings.ts).
# 2. Turn off inlined critical CSS: it adds an inline onload handler that a
#    strict Content Security Policy blocks, and the page would stay unstyled.
RUN test -n "$API_ORIGIN" && test -n "$AUTH_ORIGIN" \
 && sed -i "s#http://localhost:3000#${API_ORIGIN}#; s#http://localhost:8080#${AUTH_ORIGIN}#" apps/web/src/app/app-settings.ts \
 && grep -q "'${API_ORIGIN}/api/v1'" apps/web/src/app/app-settings.ts \
 && grep -q "'${AUTH_ORIGIN}/realms/delivery-platform'" apps/web/src/app/app-settings.ts \
 && node -e "const f='apps/web/angular.json',fs=require('fs'),j=JSON.parse(fs.readFileSync(f));j.projects.web.architect.build.configurations.production.optimization={scripts:true,fonts:true,styles:{minify:true,inlineCritical:false}};fs.writeFileSync(f,JSON.stringify(j,null,2))" \
 && npm run build -w apps/web

FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
ARG API_ORIGIN
ARG AUTH_ORIGIN
ENV API_ORIGIN=$API_ORIGIN AUTH_ORIGIN=$AUTH_ORIGIN
# The image fills in ${API_ORIGIN} and ${AUTH_ORIGIN} when it starts.
ENV NGINX_ENVSUBST_FILTER="^(API|AUTH)_ORIGIN$"
COPY infra/docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist/web/browser /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
```

**`infra/docker/nginx.conf.template`**

<!-- file: infra/docker/nginx.conf.template -->
```nginx
# Serves the compiled Angular app. ADR 0003 asks for a strict Content Security Policy.
# 'unsafe-inline' is allowed for styles only: Angular adds component styles at run time.
map $uri $dp_cache {
    default                                "no-cache";
    "~-[A-Z0-9]{8}\.(js|css|woff2?)$"      "public, max-age=31536000, immutable";
}

server {
    listen 8080;
    server_tokens off;
    root /usr/share/nginx/html;

    gzip on;
    gzip_min_length 1024;
    gzip_types text/css text/javascript application/javascript application/json image/svg+xml;

    add_header Cache-Control $dp_cache always;
    add_header Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self'; connect-src 'self' ${API_ORIGIN} ${AUTH_ORIGIN}; form-action 'self' ${AUTH_ORIGIN}; base-uri 'self'; frame-ancestors 'none'" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Strict-Transport-Security "max-age=31536000" always;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 "ok\n";
    }

    # A missing asset is a 404; any other address is a page of the app.
    location ~* \.(js|css|json|ico|map|woff2?)$ {
        try_files $uri =404;
    }
    location / {
        try_files $uri /index.html;
    }
}
```

**`infra/docker/keycloak.Dockerfile`**

<!-- file: infra/docker/keycloak.Dockerfile -->
```dockerfile
# Build context: the repository root.
FROM quay.io/keycloak/keycloak:26.8.3 AS builder
# Build options. KC_CACHE=local: one Keycloak instance; remove it to run several.
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_METRICS_ENABLED=true KC_CACHE=local
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.8.3
COPY --from=builder /opt/keycloak/ /opt/keycloak/
# Made from the development realm by scripts/production-realm.mjs. It is
# imported only when the realm does not exist yet; ${...} values come from
# the environment.
COPY infra/keycloak/production/realm-delivery-platform.json /opt/keycloak/data/import/
EXPOSE 8080 9000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]
```

### Sign-in realm and database roles

**`scripts/production-realm.mjs`**

<!-- file: scripts/production-realm.mjs -->
```js
#!/usr/bin/env node
/**
 * Makes the staging/production realm from infra/keycloak/realm-delivery-platform.json:
 * no test users, no development secret, no localhost addresses. Values written
 * as ${NAME} are filled in by Keycloak from its environment at import.
 *
 *   node scripts/production-realm.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../infra/keycloak/realm-delivery-platform.json', import.meta.url);
const folder = new URL('../infra/keycloak/production/', import.meta.url);
const realm = JSON.parse(readFileSync(source, 'utf8'));

// Only the API's service account stays; people arrive by invitation.
realm.users = realm.users.filter((u) => u.serviceAccountClientId);

const client = (id) => realm.clients.find((c) => c.clientId === id);
const web = client('delivery-platform-web');
web.redirectUris = ['${DP_WEB_ORIGIN}/*'];
web.webOrigins = ['${DP_WEB_ORIGIN}'];
web.attributes['post.logout.redirect.uris'] = '${DP_WEB_ORIGIN}/*';
client('delivery-platform-admin').secret = '${DP_ADMIN_CLIENT_SECRET}';

realm.smtpServer = {
  host: '${DP_SMTP_HOST}',
  port: '${DP_SMTP_PORT}',
  from: '${DP_SMTP_FROM}',
  fromDisplayName: 'Delivery Platform (pilot)',
  ssl: 'false',
  starttls: 'true',
  auth: 'true',
  user: '${DP_SMTP_USER}',
  password: '${DP_SMTP_PASSWORD}',
};

// Password rules and sign-in event logs, which the development realm leaves out.
realm.passwordPolicy = 'length(12) and notUsername(undefined) and notEmail(undefined)';
realm.eventsEnabled = true;
realm.eventsExpiration = 7776000; // 90 days
realm.adminEventsEnabled = true;

const text = JSON.stringify(realm, null, 2) + '\n';
if (/localhost|dev-only|-dev"/.test(text)) throw new Error('A development value is left in the realm');
mkdirSync(folder, { recursive: true });
writeFileSync(new URL('realm-delivery-platform.json', folder), text);
console.log('Wrote infra/keycloak/production/realm-delivery-platform.json');
```

**`infra/postgres/production-roles.sql`**

<!-- file: infra/postgres/production-roles.sql -->
```sql
-- Staging and production: creates the roles and the two databases on a managed
-- PostgreSQL 16 server. Run it once with psql 15 or later, as the server's
-- administrator (it needs CREATEROLE and CREATEDB, not superuser).
-- Safe to run again: it then only sets the passwords.
--   dp_owner    : owns the platform's schema, runs migrations and operator scripts
--   dp_app      : NOLOGIN group the row-level-security policies are written for
--   dp_api      : the API's login, a member of dp_app
--   dp_keycloak : owns Keycloak's own database
\set ON_ERROR_STOP on
\getenv owner_password DP_OWNER_PASSWORD
\getenv api_password DP_API_PASSWORD
\getenv keycloak_password DP_KEYCLOAK_PASSWORD

SELECT format('CREATE ROLE %I %s', name, kind)
  FROM (VALUES ('dp_owner', 'LOGIN'), ('dp_app', 'NOLOGIN'), ('dp_api', 'LOGIN'), ('dp_keycloak', 'LOGIN')) AS r(name, kind)
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.name) \gexec

ALTER ROLE dp_owner PASSWORD :'owner_password';
ALTER ROLE dp_api PASSWORD :'api_password';
ALTER ROLE dp_keycloak PASSWORD :'keycloak_password';
GRANT dp_app TO dp_api;

-- PostgreSQL 16: an administrator who is not superuser must be able to act as
-- a role before it can make that role the owner of a database.
GRANT dp_owner, dp_keycloak TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

SELECT format('CREATE DATABASE %I OWNER %I', db, owner)
  FROM (VALUES ('delivery_platform', 'dp_owner'), ('keycloak', 'dp_keycloak')) AS d(db, owner)
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = d.db) \gexec

REVOKE CONNECT ON DATABASE delivery_platform, keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE delivery_platform TO dp_api;
```

### Azure

**`infra/azure/platform.bicep`**

<!-- file: infra/azure/platform.bicep -->
```bicep
// Step 1: everything that must exist before the containers: network, logs,
// registry, identities, key vaults, storage, PostgreSQL, Container Apps environment.
targetScope = 'resourceGroup'

@description('staging or production: part of every name')
@allowed(['staging', 'production'])
param environmentName string
param location string = resourceGroup().location
@description('Password of the PostgreSQL administrator. Used by the database set-up job only.')
@secure()
param postgresAdminPassword string
@description('Burstable for staging and the pilot; General Purpose when high availability is on')
param postgresSku { name: string, tier: 'Burstable' | 'GeneralPurpose' } = { name: 'Standard_B2s', tier: 'Burstable' }
param postgresHighAvailability bool = false
@description('Object ID of the person or group who fills in the platform key vault')
param vaultAdminObjectId string
@allowed(['User', 'Group', 'ServicePrincipal'])
param vaultAdminType string = 'User'

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = { application: 'delivery-platform', environment: environmentName }
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  secretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  secretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
  blobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
}

// ---------------------------------------------------------------- network
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-dp-${short}'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.20.0.0/16'] }
    subnets: [
      {
        name: 'apps'
        properties: {
          addressPrefix: '10.20.0.0/26'
          delegations: [{ name: 'aca', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'postgres'
        properties: {
          addressPrefix: '10.20.1.0/28'
          networkSecurityGroup: { id: dbNsg.id }
          // Azure adds this one itself, for the backups: named here so that a new run keeps it.
          serviceEndpoints: [{ service: 'Microsoft.Storage' }]
          delegations: [{ name: 'pg', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }]
        }
      }
    ]
  }
  resource apps 'subnets' existing = { name: 'apps' }
  resource db 'subnets' existing = { name: 'postgres' }
}

// Only the apps subnet reaches PostgreSQL.
resource dbNsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: 'nsg-dp-${short}-postgres'
  location: location
  tags: tags
  properties: {
    securityRules: [
      {
        name: 'postgres-from-apps'
        properties: {
          priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Tcp'
          sourceAddressPrefix: '10.20.0.0/26', sourcePortRange: '*'
          destinationAddressPrefix: '10.20.1.0/28', destinationPortRange: '5432'
        }
      }
      {
        // The servers of the database talk to each other when high availability is on.
        name: 'postgres-within-subnet'
        properties: {
          priority: 110, direction: 'Inbound', access: 'Allow', protocol: '*'
          sourceAddressPrefix: '10.20.1.0/28', sourcePortRange: '*'
          destinationAddressPrefix: '10.20.1.0/28', destinationPortRange: '*'
        }
      }
      {
        name: 'deny-other-vnet'
        properties: {
          priority: 4000, direction: 'Inbound', access: 'Deny', protocol: '*'
          sourceAddressPrefix: 'VirtualNetwork', sourcePortRange: '*'
          destinationAddressPrefix: '*', destinationPortRange: '*'
        }
      }
    ]
  }
}

resource dbZone 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: 'dp-${short}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags
  resource link 'virtualNetworkLinks' = {
    name: 'vnet'
    location: 'global'
    properties: { registrationEnabled: false, virtualNetwork: { id: vnet.id } }
  }
}

// ---------------------------------------------------------------- logs and registry
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-dp-${short}'
  location: location
  tags: tags
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30, workspaceCapping: { dailyQuotaGb: 1 } }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'crdp${short}${suffix}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

// ---------------------------------------------------------------- identities: one per job to do
var identityNames = ['api', 'keycloak', 'web', 'ops']
resource identities 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = [for name in identityNames: {
  name: 'id-dp-${short}-${name}'
  location: location
  tags: tags
}]
resource pullImages 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (name, i) in identityNames: {
  name: guid(registry.id, name, roles.acrPull)
  scope: registry
  properties: {
    principalId: identities[i].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
  }
}]

// ---------------------------------------------------------------- secrets
// "platform": the platform's own secrets, read one by one (roles set in step 2).
// "tenants": secrets the API itself writes for each company's connections.
var vaultProperties = {
  sku: { family: 'A', name: 'standard' }
  tenantId: subscription().tenantId
  enableRbacAuthorization: true
  enableSoftDelete: true
  softDeleteRetentionInDays: 90
  enablePurgeProtection: true
}
resource platformVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-dp-${short}-p-${suffix}'
  location: location
  tags: tags
  properties: vaultProperties
}
resource tenantsVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-dp-${short}-t-${suffix}'
  location: location
  tags: tags
  properties: vaultProperties
}
resource apiWritesTenantSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(tenantsVault.id, 'api', roles.secretsOfficer)
  scope: tenantsVault
  properties: {
    principalId: identities[0].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.secretsOfficer)
  }
}
resource adminWritesPlatformSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(platformVault.id, vaultAdminObjectId, roles.secretsOfficer)
  scope: platformVault
  properties: {
    principalId: vaultAdminObjectId
    principalType: vaultAdminType
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.secretsOfficer)
  }
}

// ---------------------------------------------------------------- attachments
// Reachable from the internet, because browsers download with 5-minute links;
// no anonymous access and no account keys.
resource storage 'Microsoft.Storage/storageAccounts@2024-01-01' = {
  name: 'stdp${short}${suffix}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      deleteRetentionPolicy: { enabled: true, days: 14 }
      containerDeleteRetentionPolicy: { enabled: true, days: 14 }
    }
  }
}
// The API opens a file only after Defender has tagged it "No threats found".
resource scanning 'Microsoft.Security/defenderForStorageSettings@2025-01-01' = {
  name: 'current'
  scope: storage
  properties: {
    isEnabled: true
    overrideSubscriptionLevelSettings: true
    malwareScanning: { onUpload: { isEnabled: true, capGBPerMonth: 50 } }
    sensitiveDataDiscovery: { isEnabled: false }
  }
}
resource apiUsesBlobs 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, 'api', roles.blobDataOwner)
  scope: storage
  properties: {
    principalId: identities[0].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataOwner)
  }
}

// ---------------------------------------------------------------- PostgreSQL, private only
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: 'psql-dp-${short}-${suffix}'
  location: location
  tags: tags
  sku: postgresSku
  properties: {
    version: '16'
    administratorLogin: 'dpadmin'
    administratorLoginPassword: postgresAdminPassword
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: environmentName == 'production' ? 35 : 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: postgresHighAvailability ? 'ZoneRedundant' : 'Disabled' }
    network: { delegatedSubnetResourceId: vnet::db.id, privateDnsZoneArmResourceId: dbZone.id }
  }
  dependsOn: [dbZone::link]
}

// ---------------------------------------------------------------- where the containers run
resource environment 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: 'cae-dp-${short}'
  location: location
  tags: tags
  properties: {
    zoneRedundant: true
    vnetConfiguration: { infrastructureSubnetId: vnet::apps.id, internal: false }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey }
    }
  }
}

output registryName string = registry.name
output platformVaultName string = platformVault.name
output storageAccountName string = storage.name
output postgresServerName string = postgres.name
output appsDomain string = environment.properties.defaultDomain
output domainVerificationId string = environment.properties.customDomainConfiguration.customDomainVerificationId
```

**`infra/azure/secrets.sh`**

<!-- file: infra/azure/secrets.sh -->
```bash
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
echo "Vault $vault is ready"
```

**`infra/azure/jobs.bicep`**

<!-- file: infra/azure/jobs.bicep -->
```bicep
// Step 2: the database jobs. Run before the apps, at every release.
targetScope = 'resourceGroup'

@allowed(['staging', 'production'])
param environmentName string
param location string = resourceGroup().location
@description('Image tag to run: the Git commit')
param imageTag string
@description('Only after a restore: the name of the restored PostgreSQL server')
param postgresName string = ''

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = { application: 'delivery-platform', environment: environmentName }
var vault = 'https://kv-dp-${short}-p-${suffix}${az.environment().suffixes.keyvaultDns}/secrets'

resource environment 'Microsoft.App/managedEnvironments@2025-01-01' existing = { name: 'cae-dp-${short}' }
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = { name: 'crdp${short}${suffix}' }
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: empty(postgresName) ? 'psql-dp-${short}-${suffix}' : postgresName
}
resource opsId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-ops' }

func fromVault(vault string, name string, identity string) object => {
  name: name
  keyVaultUrl: '${vault}/${name}'
  identity: identity
}

var jobSettings = { triggerType: 'Manual', replicaTimeout: 1800, replicaRetryLimit: 0, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 } }

resource dbSetup 'Microsoft.App/jobs@2025-01-01' = {
  name: 'dp-db-setup'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${opsId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: union(jobSettings, {
      registries: [{ server: registry.properties.loginServer, identity: opsId.id }]
      secrets: [
        fromVault(vault, 'postgres-admin-password', opsId.id)
        fromVault(vault, 'dp-owner-password', opsId.id)
        fromVault(vault, 'dp-api-password', opsId.id)
        fromVault(vault, 'dp-keycloak-password', opsId.id)
      ]
    })
    template: {
      containers: [{
        name: 'psql'
        image: '${registry.properties.loginServer}/postgres:16'
        command: ['/bin/sh', '-c', 'printf "%s" "$SETUP_SQL" | psql -d postgres -f -']
        resources: { cpu: json('0.25'), memory: '0.5Gi' }
        env: [
          { name: 'SETUP_SQL', value: loadTextContent('../postgres/production-roles.sql') }
          { name: 'PGHOST', value: postgres.properties.fullyQualifiedDomainName }
          { name: 'PGUSER', value: 'dpadmin' }
          { name: 'PGSSLMODE', value: 'require' }
          { name: 'PGPASSWORD', secretRef: 'postgres-admin-password' }
          { name: 'DP_OWNER_PASSWORD', secretRef: 'dp-owner-password' }
          { name: 'DP_API_PASSWORD', secretRef: 'dp-api-password' }
          { name: 'DP_KEYCLOAK_PASSWORD', secretRef: 'dp-keycloak-password' }
        ]
      }]
    }
  }
}

// Migrations by default; the same job runs the operator scripts with another command.
resource migrate 'Microsoft.App/jobs@2025-01-01' = {
  name: 'dp-migrate'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${opsId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: union(jobSettings, {
      registries: [{ server: registry.properties.loginServer, identity: opsId.id }]
      secrets: [fromVault(vault, 'migration-database-url', opsId.id)]
    })
    template: {
      containers: [{
        name: 'tools'
        image: '${registry.properties.loginServer}/dp-tools:${imageTag}'
        resources: { cpu: json('0.5'), memory: '1Gi' }
        env: [{ name: 'MIGRATION_DATABASE_URL', secretRef: 'migration-database-url' }]
      }]
    }
  }
}
```

**`infra/azure/apps.bicep`**

<!-- file: infra/azure/apps.bicep -->
```bicep
// Step 3: the three container apps. Run at every release, after the migrations.
targetScope = 'resourceGroup'

@allowed(['staging', 'production'])
param environmentName string
param location string = resourceGroup().location
@description('Image tag to run: the Git commit')
param imageTag string
@description('Only after a restore: the name of the restored PostgreSQL server')
param postgresName string = ''
param webHost string
param apiHost string
param authHost string
@description('false for the first run (adds the addresses), true from then on (certificates)')
param bindCertificates bool
param smtpHost string
param smtpPort string = '587'
param smtpUser string
param mailFrom string
@allowed(['off', 'anthropic', 'azure-openai', 'mistral'])
param aiProvider string = 'off'
@description('Extra API settings that are not secret, such as AI_MODEL or GITHUB_APP_ID')
param extraApiSettings { name: string, value: string }[] = []
@description('Extra API secrets: the environment name and its name in the platform vault')
param extraApiSecrets { name: string, secret: string }[] = []

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = { application: 'delivery-platform', environment: environmentName }
var vault = 'https://kv-dp-${short}-p-${suffix}${az.environment().suffixes.keyvaultDns}/secrets'

resource environment 'Microsoft.App/managedEnvironments@2025-01-01' existing = { name: 'cae-dp-${short}' }
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = { name: 'crdp${short}${suffix}' }
resource storage 'Microsoft.Storage/storageAccounts@2024-01-01' existing = { name: 'stdp${short}${suffix}' }
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: empty(postgresName) ? 'psql-dp-${short}-${suffix}' : postgresName
}
resource apiId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-api' }
resource keycloakId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-keycloak' }
resource webId 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: 'id-dp-${short}-web' }

func fromVault(vault string, name string, identity string) object => {
  name: name
  keyVaultUrl: '${vault}/${name}'
  identity: identity
}

// ---------------------------------------------------------------- addresses and certificates
var hosts = [webHost, apiHost, authHost]
resource certificates 'Microsoft.App/managedEnvironments/managedCertificates@2025-01-01' = [for host in hosts: if (bindCertificates) {
  parent: environment
  name: 'cert-${replace(host, '.', '-')}'
  location: location
  tags: tags
  properties: { subjectName: host, domainControlValidation: 'CNAME' }
}]
func domain(host string, certificateId string) object => empty(certificateId)
  ? { name: host, bindingType: 'Disabled' }
  : { name: host, bindingType: 'SniEnabled', certificateId: certificateId }

// ---------------------------------------------------------------- Keycloak: one replica
resource keycloak 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'dp-keycloak'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${keycloakId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: registry.properties.loginServer, identity: keycloakId.id }]
      secrets: [
        fromVault(vault, 'dp-keycloak-password', keycloakId.id)
        fromVault(vault, 'keycloak-bootstrap-password', keycloakId.id)
        fromVault(vault, 'keycloak-admin-client-secret', keycloakId.id)
        fromVault(vault, 'smtp-password', keycloakId.id)
      ]
      ingress: {
        external: true
        targetPort: 8080
        customDomains: [domain(authHost, bindCertificates ? certificates[2].id : '')]
      }
    }
    template: {
      scale: { minReplicas: 1, maxReplicas: 1 }
      containers: [{
        name: 'keycloak'
        image: '${registry.properties.loginServer}/dp-keycloak:${imageTag}'
        resources: { cpu: json('1.0'), memory: '2Gi' }
        env: [
          { name: 'KC_HOSTNAME', value: 'https://${authHost}' }
          { name: 'KC_HTTP_ENABLED', value: 'true' }
          { name: 'KC_PROXY_HEADERS', value: 'xforwarded' }
          { name: 'KC_DB_URL', value: 'jdbc:postgresql://${postgres.properties.fullyQualifiedDomainName}:5432/keycloak?sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory' }
          { name: 'KC_DB_USERNAME', value: 'dp_keycloak' }
          { name: 'KC_DB_PASSWORD', secretRef: 'dp-keycloak-password' }
          { name: 'KC_BOOTSTRAP_ADMIN_USERNAME', value: 'bootstrap-admin' }
          { name: 'KC_BOOTSTRAP_ADMIN_PASSWORD', secretRef: 'keycloak-bootstrap-password' }
          { name: 'DP_WEB_ORIGIN', value: 'https://${webHost}' }
          { name: 'DP_ADMIN_CLIENT_SECRET', secretRef: 'keycloak-admin-client-secret' }
          { name: 'DP_SMTP_HOST', value: smtpHost }
          { name: 'DP_SMTP_PORT', value: smtpPort }
          { name: 'DP_SMTP_USER', value: smtpUser }
          { name: 'DP_SMTP_PASSWORD', secretRef: 'smtp-password' }
          { name: 'DP_SMTP_FROM', value: mailFrom }
        ]
        probes: [
          { type: 'Startup', httpGet: { path: '/health/started', port: 9000 }, periodSeconds: 10, failureThreshold: 10, initialDelaySeconds: 20 }
          { type: 'Readiness', httpGet: { path: '/health/ready', port: 9000 }, periodSeconds: 10, timeoutSeconds: 5 }
          { type: 'Liveness', httpGet: { path: '/health/live', port: 9000 }, periodSeconds: 30, timeoutSeconds: 5 }
        ]
      }]
    }
  }
}

// ---------------------------------------------------------------- API: never zero replicas, it runs the background jobs
resource api 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'dp-api'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${apiId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: registry.properties.loginServer, identity: apiId.id }]
      secrets: concat([
        fromVault(vault, 'database-url', apiId.id)
        fromVault(vault, 'keycloak-admin-client-secret', apiId.id)
        fromVault(vault, 'smtp-password', apiId.id)
      ], map(extraApiSecrets, s => fromVault(vault, s.secret, apiId.id)))
      ingress: {
        external: true
        targetPort: 3000
        customDomains: [domain(apiHost, bindCertificates ? certificates[1].id : '')]
      }
    }
    template: {
      scale: {
        minReplicas: environmentName == 'production' ? 2 : 1
        maxReplicas: 3
        rules: [{ name: 'http', http: { metadata: { concurrentRequests: '50' } } }]
      }
      containers: [{
        name: 'api'
        image: '${registry.properties.loginServer}/dp-api:${imageTag}'
        resources: { cpu: json('0.5'), memory: '1Gi' }
        env: concat([
          { name: 'DATABASE_URL', secretRef: 'database-url' }
          { name: 'OIDC_ISSUER', value: 'https://${authHost}/realms/delivery-platform' }
          { name: 'OIDC_AUDIENCE', value: 'delivery-platform-api' }
          { name: 'WEB_ORIGIN', value: 'https://${webHost}' }
          { name: 'API_PUBLIC_URL', value: 'https://${apiHost}' }
          { name: 'KEYCLOAK_ADMIN_CLIENT_SECRET', secretRef: 'keycloak-admin-client-secret' }
          // Tells the Azure libraries which identity to use.
          { name: 'AZURE_CLIENT_ID', value: apiId.properties.clientId }
          { name: 'AZURE_STORAGE_ACCOUNT_URL', value: 'https://${storage.name}.blob.${az.environment().suffixes.storage}' }
          { name: 'FILE_SCAN', value: 'defender' }
          { name: 'SECRET_STORE', value: 'keyvault' }
          { name: 'AZURE_KEY_VAULT_URL', value: 'https://kv-dp-${short}-t-${suffix}${az.environment().suffixes.keyvaultDns}' }
          { name: 'SMTP_HOST', value: smtpHost }
          { name: 'SMTP_PORT', value: smtpPort }
          { name: 'SMTP_USER', value: smtpUser }
          { name: 'SMTP_PASSWORD', secretRef: 'smtp-password' }
          { name: 'MAIL_FROM', value: 'Delivery Platform (pilot) <${mailFrom}>' }
          { name: 'AI_PROVIDER', value: aiProvider }
        ], extraApiSettings, map(extraApiSecrets, s => { name: s.name, secretRef: s.secret }))
        probes: [
          { type: 'Startup', httpGet: { path: '/api/v1/health', port: 3000 }, periodSeconds: 3, failureThreshold: 10, initialDelaySeconds: 3 }
          { type: 'Readiness', httpGet: { path: '/api/v1/health', port: 3000 }, periodSeconds: 10 }
          { type: 'Liveness', httpGet: { path: '/api/v1/health', port: 3000 }, periodSeconds: 30, timeoutSeconds: 5 }
        ]
      }]
    }
  }
}

// ---------------------------------------------------------------- web app
resource web 'Microsoft.App/containerApps@2025-01-01' = {
  name: 'dp-web'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${webId.id}': {} } }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [{ server: registry.properties.loginServer, identity: webId.id }]
      ingress: {
        external: true
        targetPort: 8080
        customDomains: [domain(webHost, bindCertificates ? certificates[0].id : '')]
      }
    }
    template: {
      scale: { minReplicas: environmentName == 'production' ? 2 : 1, maxReplicas: 3 }
      containers: [{
        name: 'web'
        image: '${registry.properties.loginServer}/dp-web:${imageTag}'
        resources: { cpu: json('0.25'), memory: '0.5Gi' }
        probes: [{ type: 'Liveness', httpGet: { path: '/healthz', port: 8080 }, periodSeconds: 30 }]
      }]
    }
  }
}
```

**`infra/azure/release.sh`**

<!-- file: infra/azure/release.sh -->
```bash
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
```

**`infra/azure/run-tool.sh`**

<!-- file: infra/azure/run-tool.sh -->
```bash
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
```

**`infra/azure/monitoring.bicep`**

<!-- file: infra/azure/monitoring.bicep -->
```bicep
// Optional, once per environment: emails when something is wrong, and a budget.
targetScope = 'resourceGroup'

@allowed(['staging', 'production'])
param environmentName string
param alertEmail string
@description('Monthly amount in the currency of your subscription')
param monthlyBudget int
@description('First day of the current month, such as 2027-01-01')
param budgetStart string

var short = environmentName == 'production' ? 'prod' : 'stag'
var suffix = take(uniqueString(resourceGroup().id), 6)

resource api 'Microsoft.App/containerApps@2025-01-01' existing = { name: 'dp-api' }
resource keycloak 'Microsoft.App/containerApps@2025-01-01' existing = { name: 'dp-keycloak' }
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = { name: 'psql-dp-${short}-${suffix}' }

resource people 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: 'ag-dp-${short}'
  location: 'global'
  properties: {
    groupShortName: 'dp-${short}'
    enabled: true
    emailReceivers: [{ name: 'operators', emailAddress: alertEmail, useCommonAlertSchema: true }]
  }
}

type Rule = {
  name: string
  text: string
  scope: string
  metricNamespace: string
  metric: string
  aggregation: 'Average' | 'Maximum' | 'Total'
  operator: 'GreaterThan' | 'LessThan'
  threshold: int
  severity: int
  dimensions: { name: string, operator: 'Include', values: string[] }[]
}
var apps = 'Microsoft.App/containerApps'
var database = 'Microsoft.DBforPostgreSQL/flexibleServers'
var rules Rule[] = [
  { name: 'api-errors', text: 'More than 10 API answers with a 5xx status in 5 minutes', scope: api.id, metricNamespace: apps, metric: 'Requests', aggregation: 'Total', operator: 'GreaterThan', threshold: 10, severity: 2, dimensions: [{ name: 'statusCodeCategory', operator: 'Include', values: ['5xx'] }] }
  { name: 'api-stopped', text: 'No running copy of the API', scope: api.id, metricNamespace: apps, metric: 'Replicas', aggregation: 'Maximum', operator: 'LessThan', threshold: 1, severity: 0, dimensions: [] }
  { name: 'signin-stopped', text: 'No running copy of Keycloak', scope: keycloak.id, metricNamespace: apps, metric: 'Replicas', aggregation: 'Maximum', operator: 'LessThan', threshold: 1, severity: 0, dimensions: [] }
  { name: 'db-stopped', text: 'PostgreSQL does not answer', scope: postgres.id, metricNamespace: database, metric: 'is_db_alive', aggregation: 'Maximum', operator: 'LessThan', threshold: 1, severity: 0, dimensions: [] }
  { name: 'db-storage', text: 'PostgreSQL storage is over 80% full', scope: postgres.id, metricNamespace: database, metric: 'storage_percent', aggregation: 'Average', operator: 'GreaterThan', threshold: 80, severity: 2, dimensions: [] }
  { name: 'db-cpu', text: 'PostgreSQL processor use is over 85%', scope: postgres.id, metricNamespace: database, metric: 'cpu_percent', aggregation: 'Average', operator: 'GreaterThan', threshold: 85, severity: 3, dimensions: [] }
]

resource alerts 'Microsoft.Insights/metricAlerts@2018-03-01' = [for rule in rules: {
  name: 'dp-${short}-${rule.name}'
  location: 'global'
  properties: {
    description: rule.text
    severity: rule.severity
    enabled: true
    scopes: [rule.scope]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [{
        criterionType: 'StaticThresholdCriterion'
        name: rule.name
        metricNamespace: rule.metricNamespace
        metricName: rule.metric
        timeAggregation: rule.aggregation
        operator: rule.operator
        threshold: rule.threshold
        dimensions: rule.dimensions
      }]
    }
    actions: [{ actionGroupId: people.id }]
  }
}]

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'dp-${short}-monthly'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStart }
    notifications: {
      reached80: { enabled: true, operator: 'GreaterThan', threshold: 80, contactEmails: [alertEmail] }
      forecast100: { enabled: true, operator: 'GreaterThan', threshold: 100, thresholdType: 'Forecasted', contactEmails: [alertEmail] }
    }
  }
}
```

### Pipeline

**`.github/workflows/deploy-azure.yml`**

<!-- file: .github/workflows/deploy-azure.yml -->
```yaml
name: Deploy to Azure

on:
  workflow_dispatch:
    inputs:
      environment:
        description: Where to deploy
        type: choice
        options: [staging, production]
        default: staging
      rollback_tag:
        description: To go back, the image tag that ran before (leave empty to deploy this commit)
        type: string
        default: ''

permissions:
  contents: read
  id-token: write # signs in to Azure without a stored password

concurrency:
  group: deploy-azure-${{ inputs.environment }}
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    # Add required reviewers to the production environment in the repository settings.
    environment: ${{ inputs.environment }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - uses: azure/login@8c334a195cbb38e46038007b304988d888bf676a
        with:
          client-id: ${{ vars.AZURE_CLIENT_ID }}
          tenant-id: ${{ vars.AZURE_TENANT_ID }}
          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}
      - name: Build, migrate, deploy, check
        env:
          ENVIRONMENT: ${{ inputs.environment }}
          ROLLBACK_TAG: ${{ inputs.rollback_tag }}
          RG: ${{ vars.AZURE_RESOURCE_GROUP }}
          WEB_HOST: ${{ vars.WEB_HOST }}
          API_HOST: ${{ vars.API_HOST }}
          AUTH_HOST: ${{ vars.AUTH_HOST }}
          SMTP_HOST: ${{ vars.SMTP_HOST }}
          SMTP_USER: ${{ vars.SMTP_USER }}
          MAIL_FROM: ${{ vars.MAIL_FROM }}
          # Optional: see "AI, GitHub and Jira settings" and "Restore" in the guide.
          EXTRA_PARAMETERS: ${{ vars.EXTRA_PARAMETERS }}
          POSTGRES_SERVER: ${{ vars.POSTGRES_SERVER }}
        run: |
          if [ -n "$ROLLBACK_TAG" ]; then export TAG="$ROLLBACK_TAG" SKIP_BUILD=1; fi
          bash infra/azure/release.sh
```
