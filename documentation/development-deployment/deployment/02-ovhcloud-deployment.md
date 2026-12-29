# Deploy to OVHcloud

This guide takes you from an empty OVHcloud project to a running platform with HTTPS, a managed private database, backups and a deployment procedure. Do it first for **staging**, then again for **production**, in two separate projects. Allow one day the first time.

> **How this guide was checked (28 December 2026).** The Terraform and Bicep files, scripts and pipeline pass their checkers. The complete server set-up was rehearsed on one machine: roles, migrations, `deploy.sh`, a failed release that went back by itself, Nginx and HTTPS sign-in all worked. In that rehearsal PostgreSQL, its certificate authority and the HTTPS certificates were local stand-ins. **Nothing was created in a real OVHcloud project**, and email, Blob Storage and Key Vault were not exercised.

**On this page:** [Result](#1-what-you-will-have) · [Prepare](#2-prepare) · [Files](#3-the-deployment-files) · [Infrastructure](#4-create-the-infrastructure) · [Server](#5-secure-the-server) · [Database](#6-private-network-and-database) · [Azure part](#7-attachments-and-company-secrets-on-azure) · [Settings](#8-settings-and-secrets) · [Images](#9-build-the-images) · [Nginx and HTTPS](#10-domain-names-nginx-and-https) · [Deploy](#11-first-deployment) · [First company](#12-first-administrator-and-first-company) · [Pipeline](#13-pipeline) · [Monitoring](#14-logs-and-monitoring) · [Backup and recovery](#15-backup-rollback-and-recovery) · [Growth and cost](#16-growth-and-cost) · [Security](#17-security-summary) · [Problems](#18-problems)

## 1. What you will have

```mermaid
flowchart TB
  U[Browser] -- "HTTPS 443" --> N
  U -- "5-minute download links" --> ST
  subgraph ovh["OVHcloud Public Cloud, Paris (EU-WEST-PAR)"]
    subgraph vm["Server b3-8, Ubuntu 24.04"]
      N[Nginx + certificates]
      subgraph dk["Docker, ports on 127.0.0.1 only"]
        W[web :8081]
        A[api :3000]
        K[keycloak :8080]
      end
      N --> W & A & K
    end
    PG[("Managed PostgreSQL 16\nprivate network 10.30.0.0/24")]
    A & K --> PG
  end
  subgraph az["Small Azure part, France Central"]
    ST[(Blob Storage + Defender)]
    KV[Key Vault]
  end
  A --> ST & KV
  A & K --> S[SMTP provider]
  G[GitHub: images] -. pull .-> dk
```

**Which services, and why:**

| Service | Decision | Reason |
|---|---|---|
| **Public Cloud instance** (b3-8: 2 vCores, 8 GB) | **Yes** | Hourly price, private network with the database, created by Terraform. The containers used about 0.8 GB in our rehearsal without load |
| **Managed PostgreSQL** | **Yes** | Backups, updates and a standby node without your own work |
| **Private network** | **Yes** | The database has no public address |
| **Nginx** on the server | **Yes** | HTTPS, limits on sign-in attempts, console closed to strangers |
| VPS | No | Cheaper, but can't join the private network of a managed database in the same simple way |
| Dedicated server | No | Power that a pilot doesn't need, and hardware failures become your work |
| Load Balancer | Later | Useful from two servers on |
| Managed Kubernetes | Later | Good once several servers are needed; too much for three containers |
| Object Storage | Not yet | The code can't use it for attachments. See below |
| Managed Private Registry | Optional | GitHub's registry is enough and already there |

**Limits to accept:** one server is a single point of failure. If it stops, the platform stops until it restarts, or until you have rebuilt it (about an hour). You also patch the system and watch it yourself. If that is not acceptable, choose [Azure](01-azure-deployment.md), or see [Growth](#16-growth-and-cost).

### What stays on Azure, and why

Three functions of the platform exist only for Azure today, and it refuses their development stand-ins in production:

| Function | Azure service | Without it |
|---|---|---|
| Attachments | Blob Storage | Uploads fail |
| Virus scan | Defender for Storage | Files never open |
| Secrets of the companies' Azure DevOps and Jira connections | Key Vault | The connection can't be saved |

So this guide creates a small Azure part, in Paris too. **An installation on OVHcloud alone needs new code first:** an Object Storage version of `FileStore`, a virus scanner such as ClamAV, and another `SecretStore` (OVHcloud KMS or Vault). If "no US provider" is a requirement, plan that work before choosing this path.

## 2. Prepare

| Need | Detail |
|---|---|
| OVHcloud account | Verified, with a payment method, and two-factor sign-in turned on |
| Public Cloud project | One per environment. *Control Panel > Public Cloud > Create a project*. New projects have small quotas: check *Quota and Regions* |
| Azure subscription | For the part above, with the role Owner |
| A domain name | `app.`, `api.` and `auth.example.com` for production; `app.staging.` and so on for staging |
| An SMTP provider | Server, user, password, verified sender. Port 587 with STARTTLS. OVHcloud blocks port 25 on some offers |
| Your public address | For SSH: `curl -4 https://ifconfig.me`. A fixed address or a company VPN is best |

**On your computer** (Linux, or WSL on Windows): Git, Node 24, OpenSSH, Azure CLI, and Terraform 1.9 or later:

```bash
curl -fsSL https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /usr/share/keyrings/hashicorp.gpg
echo "deb [signed-by=/usr/share/keyrings/hashicorp.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/hashicorp.list
sudo apt update && sudo apt install -y terraform
terraform version                               # v1.9 or later
curl -fsSL https://aka.ms/InstallAzureCLIDeb -o /tmp/az.sh && less /tmp/az.sh && sudo bash /tmp/az.sh
ssh-keygen -t ed25519 -f ~/.ssh/dp-admin -C dp-admin     # choose a passphrase
```

**Access to OVHcloud's API.** Create a service account, which is not tied to a person:

1. In the Control Panel, *Identity and Access Management > Identities > Service account > Create a service account*. **Copy the client ID and the client secret: the secret is shown once.**
2. In the Control Panel, *Identity and Access Management > Policies*, create a policy: your service account as identity, **only this Public Cloud project** as resource, and all its actions.
3. In your terminal:

   ```bash
   export OVH_ENDPOINT=ovh-eu
   export OVH_CLIENT_ID=<CLIENT_ID>
   read -rsp 'Client secret: ' OVH_CLIENT_SECRET && export OVH_CLIENT_SECRET
   ```

Details: [service accounts](https://docs.ovhcloud.com/en/guides/manage-and-operate/api/manage-service-account) and [Terraform at OVHcloud](https://docs.ovhcloud.com/en/guides/manage-and-operate/terraform/at-ovhcloud).

## 3. The deployment files

They are in the repository. Run the commands of this guide from its root, on the commit you want to deploy.

| File | What it does |
|---|---|
| [`.dockerignore`](../../../.dockerignore), [`infra/docker`](../../../infra/docker), [`scripts/production-realm.mjs`](../../../scripts/production-realm.mjs) | The images. The same as for Azure |
| [`infra/postgres/production-roles.sql`](../../../infra/postgres/production-roles.sql) | Database roles and databases |
| [`infra/ovh/main.tf`](../../../infra/ovh/main.tf) | Network, server, managed PostgreSQL |
| [`infra/ovh/azure-files.bicep`](../../../infra/ovh/azure-files.bicep) | The small Azure part |
| [`infra/ovh/server`](../../../infra/ovh/server) | What goes in `/opt/delivery-platform` on the server, and Nginx's configuration |
| [`.github/workflows/images-ovh.yml`](../../../.github/workflows/images-ovh.yml) | Builds the images |

They contain no secret. Change them like any other code: on a branch, with a review.

## 4. Create the infrastructure

Create `infra/ovh/staging.tfvars` (ignored by Git):

```hcl
project_id      = "<PUBLIC_CLOUD_PROJECT_ID>"
environment     = "staging"
ssh_public_key  = "<CONTENT_OF_~/.ssh/dp-admin.pub>"
admin_cidrs     = ["<YOUR_PUBLIC_ADDRESS>/32"]
database_plan   = "discovery" # one node; "production" has two
database_flavor = "b3-4"      # production starts at b3-8
```

```bash
cd infra/ovh
terraform init                                         # commit the file .terraform.lock.hcl
terraform plan -var-file=staging.tfvars -out=plan      # 6 to add, 0 to change, 0 to destroy
terraform apply plan                                   # 10 to 25 minutes
terraform output server_networks                       # the public and the private address
terraform output database_endpoints                    # host and port of PostgreSQL
terraform output -raw database_ca > postgres-ca.pem    # certificate of the database's authority (not a secret)
cd ../..
```

If the plan fails because a flavor or image is not found, that region doesn't offer it under this name: look at the list in the Control Panel and change the variable.

**Terraform's state** (`terraform.tfstate`) describes everything it created. Losing it means managing by hand. Keep it private: in a versioned Object Storage bucket [as a remote backend](https://developer.hashicorp.com/terraform/language/backend/s3) as soon as two people deploy. For production, use a second folder or workspace: `terraform workspace new production`.

**By hand instead:** in the Control Panel, create a private network with DHCP, then an instance (Ubuntu 24.04, b3-8, your key, public and private network), then *Databases > PostgreSQL 16* on the private network. In *Authorised IPs*, add `10.30.0.0/24`: it is needed on a private network too.

## 5. Secure the server

```bash
SERVER=<SERVER_PUBLIC_ADDRESS>
ssh -i ~/.ssh/dp-admin ubuntu@"$SERVER"
```

Compare the fingerprint with the one in the instance's console the first time. **From here to step 6, commands run on the server.**

**Updates, clock and automatic security updates:**

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades fail2ban ufw nginx postgresql-client curl ca-certificates
sudo timedatectl set-timezone UTC
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
echo 'Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";' | sudo tee /etc/apt/apt.conf.d/52dp-reboot
[ -f /var/run/reboot-required ] && sudo reboot      # then connect again
```

**SSH with keys only:**

```bash
sudo tee /etc/ssh/sshd_config.d/10-delivery-platform.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
X11Forwarding no
AllowUsers ubuntu deploy
MaxAuthTries 4
EOF
sudo sshd -t && sudo systemctl restart ssh
sudo sshd -T | grep -E 'permitrootlogin|passwordauthentication'     # both: no
```

**Keep this window open and try a new connection in another one**, so that a mistake can't lock you out.

**Firewall.** The security group from Terraform is the first wall, `ufw` the second:

```bash
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow from <YOUR_PUBLIC_ADDRESS> to any port 22 proto tcp
sudo ufw allow 80,443/tcp
sudo ufw --force enable && sudo ufw status verbose
sudo systemctl enable --now fail2ban && sudo fail2ban-client status sshd
```

Ports published by Docker go round `ufw`. That is why `compose.yml` binds each one to `127.0.0.1`: never remove that part.

**Docker**, from its own packages:

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "$VERSION_CODENAME")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable docker && sudo docker run --rm hello-world
```

**A user for deployments**, without `sudo`:

```bash
sudo adduser --disabled-password --gecos '' deploy
sudo usermod -aG docker deploy
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
sudo install -m 600 -o deploy -g deploy ~/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
sudo install -d -m 750 -o deploy -g deploy /opt/delivery-platform /opt/delivery-platform/certs
```

Members of the `docker` group can become root, so treat this key like an administrator's.

## 6. Private network and database

Ubuntu sometimes leaves the second network card off:

```bash
ip -br addr          # expected: a second interface, such as ens4, UP with 10.30.0.x
```

If it is there without an address, use its name in place of `ens4`:

```bash
sudo tee /etc/netplan/60-private.yaml >/dev/null <<'EOF'
network:
  version: 2
  ethernets:
    ens4:
      dhcp4: true
      dhcp4-overrides: { use-routes: false, use-dns: false }
EOF
sudo chmod 600 /etc/netplan/60-private.yaml && sudo netplan apply && ip -br addr
```

**Copy the files**, from your computer:

```bash
scp -i ~/.ssh/dp-admin infra/ovh/server/{compose.yml,deploy.sh,check.sh,*.env.example} infra/postgres/production-roles.sql deploy@"$SERVER":/opt/delivery-platform/
scp -i ~/.ssh/dp-admin infra/ovh/postgres-ca.pem deploy@"$SERVER":/opt/delivery-platform/certs/
scp -i ~/.ssh/dp-admin infra/ovh/server/nginx-delivery-platform.conf ubuntu@"$SERVER":/tmp/
```

**The administrator's password:** in the Control Panel, *Databases > your service > Users > avnadmin > Reset password*. Put it in your password manager.

**Test the connection**, on the server as `deploy` (`ssh -i ~/.ssh/dp-admin deploy@$SERVER`):

```bash
cd /opt/delivery-platform && chmod 644 certs/postgres-ca.pem
DB_HOST=<DB_PRIVATE_HOST>; DB_PORT=<DB_PORT>
psql "host=$DB_HOST port=$DB_PORT user=avnadmin dbname=defaultdb sslmode=verify-full sslrootcert=certs/postgres-ca.pem" -c 'select version()'
# PostgreSQL 16...
```

A timeout means the private network or the authorised addresses; `certificate verify failed` means the wrong `postgres-ca.pem`, or a host name that differs from the one Terraform showed.

## 7. Attachments and company secrets on Azure

On your computer:

```bash
az login && az account set --subscription "<SUBSCRIPTION_NAME_OR_ID>"
ENVIRONMENT=staging; RG=rg-dp-ovh-$ENVIRONMENT
for p in Storage KeyVault Security; do az provider register --namespace "Microsoft.$p" --wait; done
az group create -n "$RG" -l francecentral -o none

az ad app create --display-name "dp-ovh-$ENVIRONMENT" -o none
APP_ID="$(az ad app list --display-name "dp-ovh-$ENVIRONMENT" --query '[0].appId' -o tsv)"
az ad sp create --id "$APP_ID" -o none
az deployment group create -g "$RG" -n files -f infra/ovh/azure-files.bicep \
  -p environmentName="$ENVIRONMENT" apiPrincipalId="$(az ad sp show --id "$APP_ID" --query id -o tsv)" \
  --query properties.outputs

echo "AZURE_CLIENT_ID=$APP_ID"; az account show --query '{AZURE_TENANT_ID:tenantId}' -o yaml
az ad app credential reset --id "$APP_ID" --display-name server --years 1 --query password -o tsv     # AZURE_CLIENT_SECRET, shown once
```

Expected: the names of the storage account and the vault, then three values for step 8. **The client secret ends after one year.** Put a reminder in two calendars: on that day uploads stop working.

## 8. Settings and secrets

On the server, as `deploy`. The whole block runs in one terminal, because the database step uses the same passwords:

```bash
cd /opt/delivery-platform
umask 077                                        # new files: readable by this user only
for f in api keycloak tools; do cp "$f.env.example" "$f.env"; done
printf 'REGISTRY=ghcr.io/dgouissem/agilvio\nIMAGE_TAG=none\n' > .env

fill() { V="$2" perl -pi -e 's/<'"$1"'>/$ENV{V}/g' api.env keycloak.env tools.env; }
host() { V="$2" perl -pi -e 's/\b'"$1"'\.example\.com/$ENV{V}/g' api.env keycloak.env tools.env; }
ask()  { read -rsp "$1: " answer && echo && fill "$1" "'$answer'"; unset answer; }

# Generated here, never typed:
export DP_OWNER_PASSWORD="$(openssl rand -hex 24)" DP_API_PASSWORD="$(openssl rand -hex 24)" DP_KEYCLOAK_PASSWORD="$(openssl rand -hex 24)"
fill DP_OWNER_PASSWORD "$DP_OWNER_PASSWORD"
fill DP_API_PASSWORD "$DP_API_PASSWORD"
fill DP_KEYCLOAK_PASSWORD "$DP_KEYCLOAK_PASSWORD"
fill KEYCLOAK_ADMIN_CLIENT_SECRET "$(openssl rand -hex 24)"
fill KEYCLOAK_BOOTSTRAP_PASSWORD "$(openssl rand -hex 24)"

# Yours:
fill DB_PRIVATE_HOST "$DB_HOST"; fill DB_PORT "$DB_PORT"
host app app.staging.example.com; host api api.staging.example.com; host auth auth.staging.example.com
fill AZURE_TENANT_ID <AZURE_TENANT_ID>; fill AZURE_CLIENT_ID <AZURE_CLIENT_ID>
fill VAULT_NAME <VAULT_NAME>; fill STORAGE_ACCOUNT <STORAGE_ACCOUNT>
fill SMTP_HOST <SMTP_HOST>; fill SMTP_USER <SMTP_USER>
ask AZURE_CLIENT_SECRET
ask SMTP_PASSWORD
```

**Check:**

```bash
grep -nE '<[A-Z_]+>' *.env          # prints nothing: no placeholder is left
grep -n 'no-reply@' *.env           # correct the sender address, in both files
ls -l *.env .env                    # -rw------- deploy deploy
```

**Create the roles and databases**, in the same terminal. It asks for avnadmin's password:

```bash
psql "host=$DB_HOST port=$DB_PORT user=avnadmin dbname=defaultdb sslmode=verify-full sslrootcert=certs/postgres-ca.pem" -f production-roles.sql
unset DP_OWNER_PASSWORD DP_API_PASSWORD DP_KEYCLOAK_PASSWORD
```

Expected: `CREATE ROLE` four times, `CREATE DATABASE` twice, `GRANT`, without `ERROR`. Don't create these users in the Control Panel: it would give them more rights.

| File | Read by | Holds |
|---|---|---|
| `api.env` | The API | The limited database role, the Azure identity, SMTP |
| `keycloak.env` | Keycloak | Keycloak's own database role, SMTP |
| `tools.env` | The migration container only, while it runs | The database owner |
| `.env` | Compose | Registry and version. No secret |

Copy the three files to your password manager as secure notes: they are not in any backup.

## 9. Build the images

**With GitHub** (recommended). In *Settings > Environments*, create `ovh-staging` with the variables `API_HOST` and `AUTH_HOST` (`api.staging.example.com`, without `https://`). Then *Actions > Build images for OVHcloud > Run workflow*. The workflow must be on the default branch before the button appears. The result page says the tag, such as `staging-1a2b3c4d5e6f`.

**Or on your computer**, with Docker:

```bash
REG=ghcr.io/dgouissem/agilvio; TAG=staging-$(git rev-parse --short=12 HEAD)
node scripts/production-realm.mjs
docker build -f infra/docker/api.Dockerfile --target runtime -t $REG/dp-api:$TAG .
docker build -f infra/docker/api.Dockerfile --target tools -t $REG/dp-tools:$TAG .
docker build -f infra/docker/keycloak.Dockerfile -t $REG/dp-keycloak:$TAG .
docker build -f infra/docker/web.Dockerfile -t $REG/dp-web:$TAG \
  --build-arg API_ORIGIN=https://api.staging.example.com --build-arg AUTH_ORIGIN=https://auth.staging.example.com .
for i in api tools keycloak web; do docker push -q $REG/dp-$i:$TAG; done
```

**Let the server read them.** On GitHub, create a [personal access token (classic)](https://github.com/settings/tokens) with only `read:packages`. On the server, as `deploy`:

```bash
docker login ghcr.io -u <GITHUB_USER>      # paste the token as password
```

Docker keeps it unencrypted in `/home/deploy/.docker/config.json`, so give it no other right.

## 10. Domain names, Nginx and HTTPS

At your DNS provider, add three **A** records to the server's public address: `app.staging`, `api.staging`, `auth.staging`. Then on the server, as `ubuntu`:

```bash
for h in app api auth; do dig +short "$h.staging.example.com"; done      # the server's address, three times

sudo cp /tmp/nginx-delivery-platform.conf /etc/nginx/sites-available/delivery-platform
sudo sed -i 's/\b\(app\|api\|auth\)\.example\.com/\1.staging.example.com/; s#203.0.113.10/32#<YOUR_PUBLIC_ADDRESS>/32#' /etc/nginx/sites-available/delivery-platform
sudo ln -s /etc/nginx/sites-available/delivery-platform /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

**Certificates** from Let's Encrypt, free, renewed by themselves:

```bash
sudo snap install --classic certbot && sudo ln -sf /snap/bin/certbot /usr/bin/certbot
sudo certbot --nginx --redirect --agree-tos -m <OPERATORS_EMAIL> \
  -d app.staging.example.com -d api.staging.example.com -d auth.staging.example.com
sudo certbot renew --dry-run                                # Congratulations, all simulated renewals succeeded
curl -sI https://app.staging.example.com | head -1          # HTTP/1.1 502 Bad Gateway: right, nothing runs behind it yet
```

If the domain has CAA records, allow `letsencrypt.org`.

## 11. First deployment

On the server, as `deploy`:

```bash
cd /opt/delivery-platform && chmod +x deploy.sh check.sh
./deploy.sh staging-1a2b3c4d5e6f
```

Expected, after 2 to 5 minutes: `All migrations have been successfully applied.`, then `Running staging-1a2b3c4d5e6f (before: none)`.

**What it does:** pulls the images, applies the migrations, starts the new containers, waits until they are healthy. If something fails, it goes back to the version before and ends with an error. Between the two versions, the platform is away for some seconds, and sign-in for up to a minute. On the very first run there is no version to go back to.

```bash
docker compose ps                                                # three times "healthy"
curl -s https://api.staging.example.com/api/v1/health            # {"status":"ok"}
curl -s https://auth.staging.example.com/realms/delivery-platform/.well-known/openid-configuration | head -c 120
./check.sh                                                       # All good
```

**Start and stop.** Docker starts with the server and brings the containers back (`restart: unless-stopped`), so no extra service is needed.

```bash
docker compose restart api      # one service
docker compose up -d            # after a change in a .env file
docker compose stop             # everything, until the next "up -d"
```

## 12. First administrator and first company

1. **Your own Keycloak administrator.** From the address you allowed in Nginx, open `https://auth.staging.example.com/admin/`. Sign in as `bootstrap-admin`; the password is in `keycloak.env`. In the realm **master**: *Users > Create new user*, *Credentials > Set password*, *Role mapping > Assign role > Realm roles > admin*, and **Configure OTP** under *Required user actions*.
2. Sign in as the new administrator and **delete `bootstrap-admin`**. Remove the two `KC_BOOTSTRAP_...` lines from `keycloak.env`, then `docker compose up -d`.
3. **The first company:**

   ```bash
   docker compose run --rm tools npm run tenant:create -w apps/api -- \
     --slug acme-bank --name "Acme Bank" --admin-email <ADMIN_EMAIL> --admin-name "<ADMIN_NAME>" --language en
   # Created company "Acme Bank" (acme-bank), id ...
   ```

4. **The first person's account.** The script creates the person in the platform, not in Keycloak. In the realm **delivery-platform**: *Users > Create new user* with the same email, turn on *Email verified*, then *Credentials > Credential reset* with *Update Password*. They receive an email, which also proves that SMTP works.
5. That person signs in and invites the others from the platform.

**Test before you invite anyone:** sign in, create a business request, attach a small PDF, wait until its scan is finished, download it, and invite a second address of yours. That covers the database, the Azure part, email and sign-in.

**AI, GitHub and Jira:** add their [settings](../architecture/01-application-architecture.md#optional-services) to `api.env`, then `docker compose up -d`.

## 13. Pipeline

```mermaid
flowchart LR
  PR[Pull request] --> CI[CI] --> M[Merge to main] --> B[Build images: staging] --> S["ssh: deploy.sh on staging"]
  S --> T[Check by hand] --> BP[Build images: production, same commit] --> P["ssh: deploy.sh on production"]
```

The last step is a command that a person runs:

```bash
ssh -i ~/.ssh/dp-admin deploy@"$SERVER" /opt/delivery-platform/deploy.sh staging-<COMMIT>
```

This is on purpose. For GitHub to do it, SSH would have to be open to all of GitHub's addresses, with a key that can become root. If you want it automatic later, install a [self-hosted runner](https://docs.github.com/actions/concepts/runners/self-hosted-runners) **on a separate small machine in the private network**, and only for a private repository: on a public one, a stranger's pull request could run code on it.

For production, create the GitHub environment `ovh-production` with *Required reviewers* and *Deployment branches* limited to `main`.

## 14. Logs and monitoring

```bash
docker compose logs -f --tail 100 api                    # live; keycloak and web too
docker compose logs --since 1h api | grep -E 'ERROR|WARN'
sudo tail -f /var/log/nginx/access.log /var/log/nginx/error.log
sudo journalctl -u ssh -u docker --since today
docker stats --no-stream; df -h /; free -h
```

Docker keeps 10 files of 20 MB per container. For longer, send them to OVHcloud's Logs Data Platform or another log service.

**Alerts, in three parts:**

1. **From outside:** an uptime service that calls `https://<API_HOST>/api/v1/health` and `https://<AUTH_HOST>/realms/delivery-platform/.well-known/openid-configuration` each minute.
2. **From the server:** `check.sh` looks at the containers, the disk and the certificates. Let it report to a "heartbeat" service, which warns you when the report does not come. As `deploy`, `crontab -e`:

   ```cron
   */5 * * * * /opt/delivery-platform/check.sh >/dev/null && curl -fsS -m 10 <HEARTBEAT_URL> >/dev/null
   ```

3. **The database:** in the Control Panel, *Databases > your service > Metrics*: processor, memory, disk and connections. Look each week, and turn on the email alerts your plan offers.

**Debugging:** `docker compose exec api sh` opens a shell. Don't open Node's debugger on a server; reproduce the problem locally with the same commit.

## 15. Backup, rollback and recovery

| What | How | Kept |
|---|---|---|
| Both databases | By OVHcloud, each day at 02:00 UTC, plus the changes since | *Discovery*: 2 days. *Production*: 14 days |
| Attachments | Azure, three zones; deleted files can be brought back | 14 days |
| `api.env`, `keycloak.env`, `tools.env` | Your password manager | Always |
| Server | Nothing on it is unique: rebuilt from this guide | |

**Go back to the version before:** `./deploy.sh <PREVIOUS_TAG>`. `docker image ls --format '{{.Repository}}:{{.Tag}}' | grep dp-api` lists those still on the server. Migrations are not undone, so each one must also work with the version before it.

**Restore the database:**

1. Control Panel, *Databases > your service > Backups*: choose a backup or a point in time, and restore **to a new service**, in the same private network, with `10.30.0.0/24` authorised.
2. On the server, put the new host and port in the three `.env` files. Download the new service's certificate authority to `certs/postgres-ca.pem` if it is different.
3. `docker compose up -d`, then `./check.sh`, then sign in.
4. Tell Terraform about the new service (`terraform state rm` for the old one, `terraform import` for the new one), and delete the old one when you no longer need it.

**The server is lost:** `terraform apply -replace=ovh_cloud_instance.server -var-file=...`, then steps 5, 6 (network and files), 8 (from your password manager, without the role SQL), 10 and 11. Practise it on staging and write down the time.

**Clean up old images** once a month: `docker image prune -a --filter until=720h`.

More in [Backup and recovery](../operations/04-backup-and-recovery.md).

## 16. Growth and cost

Prices from OVHcloud's public list, 28 December 2026, in **US dollars without VAT** per month. Check [the list](https://www.ovhcloud.com/en/public-cloud/prices/) before you order.

| Part | Staging | Production |
|---|---|---|
| Server b3-8 | 44 | 44 (38 with a 12-month plan) |
| Public address | 2 | 2 |
| PostgreSQL | 68 (*Discovery* b3-4) | 384 (*Production* b3-8, two nodes) |
| Azure part | a few dollars, by use | a few dollars, by use |
| **Total, about** | **115** | **430** |

The managed database is most of it. Newer *Gen2* plans are listed cheaper (*Essential* about 64, *Business* with two nodes about 164), which would bring production to about 210. They were not tested with this Terraform file: check that Paris offers them, with PostgreSQL 16 and the private network.

**To grow**, in this order: a larger server (`server_flavor = "b3-16"`; plan a short stop), a larger database, then two servers behind a Load Balancer. That last step also means moving Keycloak to several copies and Nginx's work to the Load Balancer. At that point compare again with Managed Kubernetes and with Azure.

## 17. Security summary

| Subject | What this guide does | What you still do |
|---|---|---|
| Network | Only 80 and 443 for everyone, 22 for you, database without public address | Change `admin_cidrs`, `ufw` and Nginx together when your address changes |
| System | Security updates each night, keys only, fail2ban | Read [Ubuntu's notices](https://ubuntu.com/security/notices); upgrade before the end of support |
| Containers | No added rights, not root, memory limits | Rebuild each month, for updated base images |
| Keycloak | Console for your address only, sign-in attempts limited, brute-force protection | Second factor for each administrator |
| Database | Certificate checked, separate roles | Reset avnadmin's password after the set-up |
| Secrets | Files with mode 600 | Change them each year, and when someone leaves: [how](../operations/03-security-and-hardening.md#changing-secrets) |

## 18. Problems

| What you see | Why | What to do |
|---|---|---|
| Terraform: `This credential does not exist` or `403` | Wrong key, or the IAM policy misses the project | [Step 2](#2-prepare) |
| SSH: `Connection timed out` | Your address changed | Correct `admin_cidrs` and apply. Then enter through the console in the Control Panel for `ufw` |
| `psql` times out | The private card has no address, or the range is not authorised | [Step 6](#6-private-network-and-database) |
| `self-signed certificate in certificate chain` | `certs/postgres-ca.pem` is missing or can't be read by the container | `chmod 644 certs/postgres-ca.pem` |
| `permission denied to create role` in the role SQL | Not signed in as `avnadmin` | [Step 6](#6-private-network-and-database) |
| `pull access denied` | The token is wrong or has expired | `docker login ghcr.io` again |
| 502 from Nginx | The container is stopped or starting | `docker compose ps`, then its logs |
| Certbot: `unauthorized`, `timeout` | DNS doesn't point here, or port 80 is closed | `dig`, then the security group and `ufw` |
| Keycloak: `HTTPS required` | `X-Forwarded-Proto` is missing | Use the Nginx file of this guide |
| The API can't invite people, 403 | `/admin/` is closed to the containers | Keep `allow 172.16.0.0/12` in Nginx |
| `too many connections` | A small database plan | Fewer connections or a larger plan; about 100 per 4 GB of memory |
| Attachments fail after a year | The Azure client secret ended | `az ad app credential reset`, `api.env`, `docker compose up -d` |

More in [Troubleshooting](../operations/01-troubleshooting.md).

## References

- [Terraform at OVHcloud](https://docs.ovhcloud.com/en/guides/manage-and-operate/terraform/at-ovhcloud) · [the provider](https://registry.terraform.io/providers/ovh/ovh/latest/docs) · [PostgreSQL: what it can do](https://docs.ovhcloud.com/en/guides/public-cloud/databases/postgresql-capabilities) · [regions](https://www.ovhcloud.com/en/public-cloud/regions-availability/)
- [Docker on Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [Certbot](https://certbot.eff.org/) · [Keycloak behind a proxy](https://www.keycloak.org/server/reverseproxy) · [Ubuntu: automatic updates](https://ubuntu.com/server/docs/how-to/software/automatic-updates/)
