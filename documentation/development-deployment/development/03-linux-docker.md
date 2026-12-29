# Linux with Docker

Reference: **Ubuntu 24.04 LTS** with Docker Engine 29 and Compose v2. Allow 10 to 15 minutes, plus the first downloads.

There are two ways. Both use the same addresses and test data.

| | **Option A (recommended)** | Option B |
|---|---|---|
| In containers | PostgreSQL, Keycloak, Azurite, Mailpit | Everything |
| On your machine | Node.js, the API, the web app | Only Docker and an editor |
| Files | `infra/docker-compose.yml`, in the repository | `infra/docker-compose.dev.yml`, in the repository |
| Choose it when | You work on the code every day | You don't want Node on the machine, or want exactly the same tools as a colleague |

> **How this guide was checked.** On 28 December 2026, both options' services, first start, sign-in as Alice in a real browser (option B), the debugger port, tests and builds were run and passed. Installing Docker follows the official documentation and was not repeated.

**On this page:** [Docker](#1-install-docker) · [Code](#2-get-the-code) · [Option A](#3-option-a-services-in-containers-node-on-the-machine) · [Option B](#4-option-b-everything-in-containers) · [How it works](#5-networks-volumes-settings-and-start-order) · [Debug](#6-debug) · [Test](#7-test) · [Logs](#8-logs-and-diagnosis) · [Database](#9-database) · [Build](#10-build-and-check-the-result) · [Speed](#11-speed) · [Workflow](#12-the-full-workflow) · [Problems](#13-problems)

## 1. Install Docker

**Needs:** 64-bit Ubuntu, 8 GB of memory (16 GB recommended), 15 GB free disk, a user with `sudo`.

From Docker's own packages, not Ubuntu's `docker.io`:

```bash
sudo apt update && sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Use Docker without `sudo`:

```bash
sudo usermod -aG docker "$USER"
newgrp docker                      # or sign out and in again
docker run --rm hello-world        # "Hello from Docker!"
docker compose version             # Docker Compose version v2.x or later
```

> **Security.** A member of the `docker` group can become root on the machine. Add only people who may be administrators. On a shared machine, use [rootless mode](https://docs.docker.com/engine/security/rootless/).

## 2. Get the code

```bash
mkdir -p ~/dev && cd ~/dev
git clone https://github.com/dgouissem/agilvio.git
cd agilvio
# Prints nothing when every port is free:
ss -ltnH | grep -E ':(3000|4200|5432|8025|1025|8080|9229|10000)\b'
```

If port 5432 is taken by a PostgreSQL on your machine: `sudo systemctl stop postgresql`.

## 3. Option A: services in containers, Node on the machine

**Install Node 24** (nvm reads the version from `.nvmrc`), then the packages:

```bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh -o /tmp/nvm-install.sh
bash /tmp/nvm-install.sh && exec bash
nvm install && npm ci
```

**Start the services:**

```bash
docker compose -f infra/docker-compose.yml up -d
docker compose -f infra/docker-compose.yml ps        # postgres: healthy, the others: running
```

The first start creates the database roles from `infra/postgres/init.sql` and imports the Keycloak realm. The API tests also need this right, once:

```bash
docker compose -f infra/docker-compose.yml exec postgres psql -U postgres -c "ALTER ROLE dp_owner CREATEDB"
```

**Settings:**

```bash
cp apps/api/.env.example apps/api/.env
```

It holds the public development values, and stand-ins for AI, Azure DevOps, GitHub and Jira, so nothing leaves your machine. The API, the migrations and the operator scripts read it, and values already set in the terminal win over it. Production never reads it.

**Tables and test data:**

```bash
npm run db:migrate                 # All migrations have been successfully applied.
npm run db:seed-dev -w apps/api    # Acme Bank: 2 projects / Globex Insurance: 1 projects
```

**Start**, in two terminals:

```bash
npm run start:dev -w apps/api -- --debug                    # Nest application successfully started
```

```bash
npm run start:web                                           # Local: http://localhost:4200/
```

**Check:** `curl -s http://localhost:3000/api/v1/health` answers `{"status":"ok"}`. Open http://localhost:4200 and sign in as `alice` / `alice-dev` or `bob` / `bob-dev`.

**Stop:** Ctrl+C in both terminals, then `docker compose -f infra/docker-compose.yml stop`. Use `down -v` instead of `stop` to erase the database too.

> `infra/docker-compose.yml` publishes its ports on every network address of your machine, and Docker's ports [go round `ufw`](https://docs.docker.com/engine/network/packet-filtering-firewalls/). On a network you don't trust, use option B, whose ports are open to your machine only.

## 4. Option B: everything in containers

The files are [`infra/docker-compose.dev.yml`](../../../infra/docker-compose.dev.yml) and [`infra/docker/dev.Dockerfile`](../../../infra/docker/dev.Dockerfile). The first lines of the Compose file explain how it works. If you also have an `apps/api/.env`, the values of the Compose file win over it.

### Start

Your user must have number 1000, like the `node` user of the image (`id -u`), because the containers write in your folder. If it is another number, see [Problems](#13-problems).

```bash
docker compose -f infra/docker-compose.dev.yml up -d --build --wait
docker compose -f infra/docker-compose.dev.yml ps
```

`setup` installs the packages, applies the migrations and adds the test data; the API starts after it. The first start takes a few minutes, mostly downloads. Expected: `postgres`, `keycloak` and `api` are `healthy`, `setup` is not in the list because it has finished.

> If `--wait` ends with an error that only says `setup` exited with code 0, all is well: some Compose versions report a container that has finished this way. Check with `ps -a`.

```bash
curl -s http://localhost:3000/api/v1/health     # {"status":"ok"}
curl -sI http://localhost:4200 | head -1        # HTTP/1.1 200 OK (the first build takes up to a minute)
```

Open http://localhost:4200 and sign in as `alice` / `alice-dev`. Save any `.ts` file: the API restarts, or the page reloads, by itself.

### Everyday commands

```bash
alias dc='docker compose -f infra/docker-compose.dev.yml'
dc up -d            # start; also applies new packages and migrations after a git pull
dc stop             # stop, keep everything
dc restart api      # restart one service
dc up -d --build    # after a change of dev.Dockerfile
dc down             # remove the containers, keep the data
dc down -v          # remove the data too: database, files, packages
docker image prune  # remove old images that nothing uses
```

## 5. Networks, volumes, settings and start order

**Networks.** The API, Keycloak, Azurite and Mailpit share one network address (the `local` container), so `localhost:8080` is Keycloak for the API as well as for your browser. PostgreSQL and the web app have their own; the API reaches the database as `postgres:5432`. The reason is explained in [Development architecture](../architecture/02-development-architecture.md#option-b-everything-in-containers). Every port is bound to `127.0.0.1`.

**Volumes.**

| Volume | Content | If you delete it |
|---|---|---|
| `pgdata` | Database | Created again, with the test data |
| `blobdata` | Attachments | Attachments of the test projects are lost |
| `root_modules`, `api_modules`, `web_modules` | Linux packages, separate from any `node_modules` on your machine | Installed again |
| `angular_cache` | Angular's build cache | The next build is slower |
| your folder, as `/workspace` | The source code | Not a volume: it is your copy |

Keycloak has no volume: with `dc down`, the accounts of people you invited disappear, while the database still knows them. Use `dc stop` to keep both, or `dc down -v` to start again with neither. Alice and Bob always work.

**Settings and secrets.** Development values are written in the Compose file on purpose: they are public and useless elsewhere. Your own keys, for example to try a real AI provider, go in `infra/docker-compose.override.local.yml`, which you must add to `.git/info/exclude` first:

```yaml
services:
  api:
    environment:
      AI_PROVIDER: mistral
      AI_MODEL: <MODEL_NAME>
      AI_API_KEY: <YOUR_KEY>
```

```bash
echo 'infra/docker-compose.override.local.yml' >> .git/info/exclude
docker compose -f infra/docker-compose.dev.yml -f infra/docker-compose.override.local.yml up -d
```

**Start order.** `postgres` healthy, then `setup` finished, then `web`; the API also waits for Keycloak to be healthy. Each check asks the real service: `pg_isready`, Keycloak's `/health/ready`, the API's `/api/v1/health`.

**Development and production are different images:**

| | Development (`dev.Dockerfile`) | Staging and production |
|---|---|---|
| Source code | Mounted from your folder | Compiled and copied in |
| Packages | All | Production ones only |
| Debugger | Open on 9229 | None |
| Keycloak | `start-dev`, HTTP, test users | `start --optimized`, HTTPS, no test users |
| Settings | In the Compose file | Key vault or protected files |
| User | `node` (1000) | `node`, no added rights |

The production files are in [`infra/docker`](../../../infra/docker). The [Azure](../deployment/01-azure-deployment.md#3-the-deployment-files) and [OVHcloud](../deployment/02-ovhcloud-deployment.md#3-the-deployment-files) guides say what each one does.

## 6. Debug

In VS Code, create `.vscode/launch.json`. For **option A**:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Attach to the API",
      "type": "node",
      "request": "attach",
      "port": 9229,
      "restart": true,
      "skipFiles": ["<node_internals>/**", "**/node_modules/**"]
    },
    {
      "name": "Web app in Chrome",
      "type": "chrome",
      "request": "launch",
      "url": "http://localhost:4200",
      "webRoot": "${workspaceFolder}/apps/web"
    },
    {
      "name": "Debug the API test file that is open",
      "type": "node",
      "request": "launch",
      "cwd": "${workspaceFolder}/apps/api",
      "program": "${workspaceFolder}/node_modules/vitest/vitest.mjs",
      "args": ["run", "${file}", "--no-file-parallelism"],
      "console": "integratedTerminal"
    }
  ]
}
```

For **option B**, the API's code lives in `/workspace` in the container, so the first entry needs two more lines. The test entry doesn't work, because the packages are not on your machine.

```json
{
  "name": "Attach to the API",
  "type": "node",
  "request": "attach",
  "port": 9229,
  "restart": true,
  "localRoot": "${workspaceFolder}",
  "remoteRoot": "/workspace",
  "skipFiles": ["<node_internals>/**", "**/node_modules/**"]
}
```

**Try it.** Open `apps/api/src/projects/projects.controller.ts`, click left of a line inside a `@Get()` method to set a breakpoint, start **Attach to the API**, then reload http://localhost:4200. The editor stops on that line. For the web app, start **Web app in Chrome** and set a breakpoint in any `.ts` file of `apps/web/src/app`.

**The whole editor in the container (option B).** Install the extension **Dev Containers** (`ms-vscode-remote.remote-containers`), start the containers, then choose **Dev Containers: Attach to Running Container** and `delivery-platform-dev-api-1`, folder `/workspace`. Autocompletion then uses the container's packages.

**Docker on another machine.** Never open port 9229 on a network: it lets anyone run code. Use an SSH tunnel, and the same configuration works:

```bash
ssh -N -L 9229:127.0.0.1:9229 -L 3000:127.0.0.1:3000 -L 4200:127.0.0.1:4200 -L 8080:127.0.0.1:8080 -L 10000:127.0.0.1:10000 <USER>@<MACHINE>
```

## 7. Test

| Tests | Option A | Option B |
|---|---|---|
| Web, 162 tests | `npm test -w apps/web` | `dc run --rm --no-deps web npm test -w apps/web` |
| API, 1,376 tests | `npm test -w apps/api` | `dc exec -w /workspace api npm test -w apps/api` |
| One API file | `cd apps/api && npx vitest run test/api-isolation.spec.ts` | `dc exec api npx vitest run test/api-isolation.spec.ts` |
| Types | `npm run typecheck -w apps/api` | `dc exec -w /workspace api npm run typecheck -w apps/api` |

For option B, give the test user its right first, once per database: `dc exec postgres psql -U postgres -c "ALTER ROLE dp_owner CREATEDB"`.

The API tests use their own database, `delivery_platform_test`, and take 3 to 4 minutes.

**End-to-end** (accessibility and page speed in Chromium, on the built web app). Option A:

```bash
npm run build -w apps/web
npx playwright install --with-deps chromium     # once
node apps/web/e2e/a11y-perf.mjs
```

Option B uses Playwright's image, with the same version as the package:

```bash
dc run --rm --no-deps web npm run build -w apps/web
docker run --rm --ipc=host --user 1000 -v "$PWD:/workspace" -w /workspace \
  -v delivery-platform-dev_root_modules:/workspace/node_modules \
  -v delivery-platform-dev_web_modules:/workspace/apps/web/node_modules \
  mcr.microsoft.com/playwright:v1.63.0-noble node apps/web/e2e/a11y-perf.mjs
```

## 8. Logs and diagnosis

```bash
dc logs -f api                      # follow one service
dc logs --since 10m api keycloak    # the last ten minutes
dc ps -a                            # states, health and exit codes
dc exec api sh                      # a shell in a container
dc exec api env | grep OIDC         # the settings it really has
docker stats --no-stream            # memory and processor use
docker inspect --format '{{json .State.Health}}' delivery-platform-dev-api-1   # why "unhealthy"
```

Every email is at http://localhost:8025. Keycloak's console is at http://localhost:8080/admin (`admin` / `admin`).

## 9. Database

```bash
dc exec postgres psql -U postgres -d delivery_platform     # a console; \dt lists the tables, \q leaves
dc exec -T postgres pg_dump -U postgres -Fc delivery_platform > /tmp/dev.dump     # a copy
dc exec -T postgres pg_restore -U postgres --clean --if-exists -d delivery_platform < /tmp/dev.dump
```

`init.sql` runs only on an empty volume. After a change to it: `dc down -v`, then `dc up -d`.

**A new migration:** they are written by hand. Add `apps/api/prisma/migrations/<date>_<name>/migration.sql`, follow [the rules for new tables](../../../README.md#rules-for-new-code), then `dc up -d setup` (option A: `npm run db:migrate`). Don't run `prisma migrate dev` or `prisma db push`: they drop the hand-written parts.

## 10. Build and check the result

```bash
npm run build                                               # option A
dc exec -w /workspace api npm run build -w apps/api         # option B
dc run --rm --no-deps web npm run build -w apps/web
ls apps/api/dist/main.js apps/web/dist/web/browser/index.html
```

**Prepare for deployment.** Check that the production images can be built from your commit:

```bash
docker build -f infra/docker/api.Dockerfile --target runtime -t dp-api:local .
docker build -f infra/docker/web.Dockerfile --build-arg API_ORIGIN=https://api.example.com \
  --build-arg AUTH_ORIGIN=https://auth.example.com -t dp-web:local .
docker image ls 'dp-*'
```

## 11. Speed

- The source is a direct mount on Linux: as fast as native.
- Packages are in volumes, and `setup` installs them only when `package-lock.json` changes.
- Give Docker no memory limit below 6 GB. Keycloak uses about 700 MB, the Angular build up to 2 GB.
- In a Dockerfile, copy `package*.json` before the code, so that a code change doesn't install the packages again.
- `docker system df` shows the disk use. `docker builder prune` empties the build cache.

## 12. The full workflow

| Step | Option A | Option B | Expected |
|---|---|---|---|
| 1. Clone | `git clone ...` | same | folder `agilvio` |
| 2. Dependencies | `npm ci` | in `up` | no `npm error` |
| 3. Settings | `apps/api/.env` | in the Compose file | |
| 4. Database | `docker compose -f infra/docker-compose.yml up -d` | `dc up -d --build --wait` | `postgres` healthy |
| 5. Migrations and data | `npm run db:migrate`, `npm run db:seed-dev -w apps/api` | in `up` | two companies |
| 6. Start | the two `npm run start...` commands | in `up` | health is `ok` |
| 7. Debug | `--debug`, then attach | attach | a breakpoint stops |
| 8. Unit tests | [table](#7-test) | [table](#7-test) | 162 passed |
| 9. Integration tests | [table](#7-test) | [table](#7-test) | 1,376 passed |
| 10. End-to-end | [commands](#7-test) | [commands](#7-test) | no failure listed, exit code 0 |
| 11. Logs | terminals, `docker compose logs` | `dc logs` | |
| 12. Build | `npm run build` | [commands](#10-build-and-check-the-result) | |
| 13. Check the build | `ls ...` | same | both files exist |
| 14. Deploy | pull request, green CI | same | merged commit |

## 13. Problems

| What you see | Why | What to do |
|---|---|---|
| `permission denied ... docker.sock` | Your session doesn't know the group yet | Sign out and in |
| `port is already allocated`, `address already in use` | Another program or the other option is running | `ss -ltnp`, stop it |
| `EACCES` in `setup` or `api` | Your user is not number 1000 | In `dev.Dockerfile`, before `RUN mkdir`: `RUN usermod -u <YOUR_ID> node && groupmod -o -g <YOUR_GROUP_ID> node`; then `dc down -v`, `dc up -d --build` |
| `setup` failed | Read it: `dc logs setup` | Often a network error during `npm ci`: run `dc up -d` again |
| `role "dp_owner" does not exist` | The volume is older than `init.sql` | `dc down -v` (erases the data) |
| Sign-in loops, or the API answers 401 | Another Keycloak answers on 8080 | `docker ps`, stop the other one |
| `keycloak` unhealthy | Less than 1 GB of memory free | `docker stats`, close programs |

More in [Troubleshooting](../operations/01-troubleshooting.md).

## References

- [Install Docker on Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [After the installation](https://docs.docker.com/engine/install/linux-postinstall/) · [Compose file](https://docs.docker.com/reference/compose-file/) · [Start order](https://docs.docker.com/compose/how-tos/startup-order/) · [Playwright in Docker](https://playwright.dev/docs/docker) · [VS Code: attach to a container](https://code.visualstudio.com/docs/devcontainers/attach-container)
