# Deploy to Microsoft Azure

This guide takes you from an empty Azure subscription to a running platform with HTTPS, private database, backups and a deployment pipeline. Do it first for **staging**, then again for **production**: the steps are the same, only the names change. Allow half a day the first time.

> **How this guide was checked (28 December 2026).** The templates compile without a warning, the scripts and the pipeline pass their checkers, and each `az` command's options were compared with Azure CLI 2.94.1. The four images were built and run together with verified database TLS, HTTPS sign-in and the strict page policy. **Nothing was created in a real Azure subscription**, so expect small surprises on the first staging deployment: quotas, permissions, waiting times.

**On this page:** [Result](#1-what-you-will-have) · [Prepare](#2-prepare) · [Files](#3-the-deployment-files) · [Foundation](#4-create-the-foundation) · [Secrets](#5-secrets) · [DNS](#6-domain-names) · [Deploy](#7-first-deployment) · [First company](#8-first-administrator-and-first-company) · [Pipeline](#9-pipeline) · [Monitoring](#10-logs-alerts-and-budget) · [Rollback and recovery](#11-rollback-and-recovery) · [Scaling and cost](#12-scaling-and-cost) · [Security](#13-security) · [Problems](#14-problems)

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
        JOBS["jobs: dp-db-setup, dp-migrate,\ndp-company-data"]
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

**On your computer** (Linux, or WSL on Windows; the scripts need `bash`): Git, Node 24, Docker, OpenSSL and Azure CLI.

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

## 3. The deployment files

They are in the repository. Run the commands of this guide from its root, on the commit you want to deploy.

| File | What it does |
|---|---|
| [`.dockerignore`](../../../.dockerignore), [`infra/docker`](../../../infra/docker) | The images: API, tools (migrations), web app, Keycloak |
| [`scripts/production-realm.mjs`](../../../scripts/production-realm.mjs) | Makes the production sign-in realm from the development one: no test users, no development secret |
| [`infra/postgres/production-roles.sql`](../../../infra/postgres/production-roles.sql) | Database roles and databases |
| [`infra/azure/platform.bicep`](../../../infra/azure/platform.bicep) | Foundation: network, registry, identities, vaults, storage, database |
| [`infra/azure/secrets.sh`](../../../infra/azure/secrets.sh) | Creates the secrets, and lets each identity read its own only |
| [`infra/azure/jobs.bicep`](../../../infra/azure/jobs.bicep), [`apps.bicep`](../../../infra/azure/apps.bicep) | The database jobs, then the three apps and the job for a company's export |
| [`infra/azure/release.sh`](../../../infra/azure/release.sh) | Build, push, migrate, deploy, check. Used by you and by the pipeline |
| [`infra/azure/run-tool.sh`](../../../infra/azure/run-tool.sh) | Runs an operator script next to the private database, or a company's export |
| [`infra/azure/monitoring.bicep`](../../../infra/azure/monitoring.bicep) | Alerts by email, and a budget |
| [`.github/workflows/deploy-azure.yml`](../../../.github/workflows/deploy-azure.yml) | The pipeline |

They contain no secret. Change them like any other code: on a branch, with a review.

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
| `postgres-admin-password`, `dp-owner-password`, `dp-api-password` | The database jobs' identity |
| `migration-database-url` | The database jobs' identity, and that of the company export |
| `dp-keycloak-password` | The jobs' identity and Keycloak |
| `database-url` | The API |
| `keycloak-admin-client-secret` | The API, Keycloak, and the company export |
| `smtp-password` | The API and Keycloak |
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
