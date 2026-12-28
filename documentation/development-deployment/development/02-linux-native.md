# Linux, native (no Docker)

Everything runs as ordinary Linux programs. Reference: **Ubuntu 24.04 LTS** (22.04 and 26.04 also work with the PostgreSQL packages below). Allow 30 to 45 minutes.

> **How this guide was checked.** On Ubuntu 24.04, 28 December 2026: the database steps, migrations, test data, Keycloak 26.8.3 with both realms, Azurite, Mailpit, the API with `.env`, both test suites (1,376 API tests and 162 web tests), the builds and the browser checks were run and passed. Installing Node with nvm and the optional systemd units were not run.

**On this page:** [Prerequisites](#1-prerequisites) · [Install](#2-install-the-programs) · [Code](#3-get-the-code) · [Database](#4-create-the-database) · [Keycloak](#5-keycloak) · [Storage and email](#6-storage-and-email) · [Settings](#7-settings) · [First start](#8-first-start) · [Debug](#9-debug) · [Test](#10-test) · [Build](#11-build-and-check-the-result) · [Daily use](#12-daily-use) · [Problems](#13-problems)

## 1. Prerequisites

| Need | Detail |
|---|---|
| Distribution | Ubuntu 24.04 LTS, 64-bit x86 |
| Memory and disk | 16 GB recommended (8 GB works), 10 GB free |
| Rights | A normal user who can use `sudo`. **Never run `npm`, the API or Keycloak as root** |
| Free ports | 3000, 4200, 5432, 8025, 1025, 8080, 9229, 10000 |

```bash
lsb_release -ds      # Ubuntu 24.04.x LTS
free -h | head -2
# Prints nothing when every port is free:
ss -ltnH | grep -E ':(3000|4200|5432|8025|1025|8080|9229|10000)\b'
```

## 2. Install the programs

System packages. `build-essential` is only for tools you may add yourself: the project compiles nothing in C.

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl unzip ca-certificates build-essential openjdk-21-jdk-headless
```

PostgreSQL 16, from the PostgreSQL project's own packages, so that the version is the same on each Ubuntu:

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-16
systemctl is-active postgresql     # active
```

Node.js 22 for your user, with nvm, which reads the version from the repository's `.nvmrc`:

```bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh -o /tmp/nvm-install.sh
less /tmp/nvm-install.sh           # read it before running it
bash /tmp/nvm-install.sh
exec bash                          # reload the shell settings (~/.bashrc)
nvm install 22 && nvm alias default 22
```

Mailpit, a single program, in your own folder:

```bash
mkdir -p ~/.local/bin ~/dev/tools
curl -fsSL https://github.com/axllent/mailpit/releases/download/v1.35.1/mailpit-linux-amd64.tar.gz | tar xz -C ~/.local/bin mailpit
grep -q '.local/bin' ~/.bashrc || echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
exec bash
```

Check:

```bash
git --version        # 2.43 or later
node --version       # v22.x
npm --version        # 10.x
java -version        # openjdk version "21...."
psql --version       # psql (PostgreSQL) 16.x
mailpit version      # v1.35.1
```

**Editor.** Install [VS Code](https://code.visualstudio.com/docs/setup/linux), then:

```bash
for e in Angular.ng-template Prisma.prisma vitest.explorer esbenp.prettier-vscode; do code --install-extension "$e"; done
```

## 3. Get the code

With an SSH key, so that no password is stored:

```bash
git config --global user.name  "<YOUR NAME>"
git config --global user.email "<YOUR EMAIL>"
ssh-keygen -t ed25519 -C "<YOUR EMAIL>"     # choose a passphrase
cat ~/.ssh/id_ed25519.pub                   # paste it in GitHub: Settings > SSH and GPG keys
ssh -T git@github.com                       # "Hi <user>! You've successfully authenticated..."

mkdir -p ~/dev && cd ~/dev
git clone git@github.com:dgouissem/agilvio.git
cd agilvio
nvm use                                     # Now using node v22.x
npm ci
```

Expected at the end of `npm ci`: `added ... packages`, no line that starts with `npm error`. It also creates the Prisma client.

**Ownership.** Everything under `~/dev/agilvio` must belong to you. If a `sudo npm` left files of root behind: `sudo chown -R "$USER:$USER" ~/dev/agilvio`.

## 4. Create the database

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 < infra/postgres/init.sql
sudo -u postgres psql -c "ALTER ROLE dp_owner CREATEDB"   # for the automatic tests
```

Expected: `CREATE ROLE` three times, `CREATE DATABASE`, then `ALTER ROLE`. (With `<`, your shell opens the file, so the `postgres` user needs no right on your home folder.)

```bash
npm run db:migrate                 # All migrations have been successfully applied.
npm run db:seed-dev -w apps/api    # Acme Bank: 2 projects / Globex Insurance: 1 projects
```

Both can be run again safely. Check that the API's role is a limited one:

```bash
psql "postgresql://dp_api:dp_api@localhost:5432/delivery_platform" -Atc "select current_user, rolsuper, rolbypassrls from pg_roles where rolname = current_user"
# dp_api|f|f
```

## 5. Keycloak

```bash
cd ~/dev/tools
curl -fsSL https://github.com/keycloak/keycloak/releases/download/26.8.3/keycloak-26.8.3.tar.gz | tar xz
mkdir -p keycloak-26.8.3/data/import
cp ~/dev/agilvio/infra/keycloak/realm-*.json keycloak-26.8.3/data/import/
# The realm sends its emails to a machine called "mailpit": that is yours.
grep -q '\bmailpit\b' /etc/hosts || echo '127.0.0.1 mailpit' | sudo tee -a /etc/hosts
```

Start it in its own terminal:

```bash
cd ~/dev/tools/keycloak-26.8.3
KC_BOOTSTRAP_ADMIN_USERNAME=admin KC_BOOTSTRAP_ADMIN_PASSWORD=admin bin/kc.sh start-dev --import-realm
```

Wait for `Listening on: http://localhost:8080`, then:

```bash
curl -s http://localhost:8080/realms/delivery-platform/.well-known/openid-configuration | grep -o '"issuer":"[^"]*"'
# "issuer":"http://localhost:8080/realms/delivery-platform"
```

The realm is imported only when it does not exist yet. To load a changed realm file, stop Keycloak, run `rm -r data/h2` in its folder and start it again.

## 6. Storage and email

Each in its own terminal:

```bash
npm install --global azurite@3.38.0      # once; goes in nvm's folder, no sudo
azurite-blob --blobHost 127.0.0.1 --location ~/dev/tools/azurite --disableTelemetry
# Azurite Blob service is successfully listening at http://127.0.0.1:10000
```

```bash
mailpit                                  # page: http://localhost:8025
```

## 7. Settings

Create `apps/api/.env` with this content, then `chmod 600 apps/api/.env`:

```ini
# Local development. Never commit this file (it is in .gitignore).
DATABASE_URL=postgresql://dp_api:dp_api@localhost:5432/delivery_platform
MIGRATION_DATABASE_URL=postgresql://dp_owner:dp_owner@localhost:5432/delivery_platform
OIDC_ISSUER=http://localhost:8080/realms/delivery-platform
WEB_ORIGIN=http://localhost:4200
API_PUBLIC_URL=http://localhost:3000
KEYCLOAK_ADMIN_CLIENT_SECRET=dev-only-admin-secret

# Attachments: Azurite, with no virus scanner
FILE_SCAN=skip
# Company secrets in an encrypted local file
SECRET_STORE=local
# Email: Mailpit
SMTP_HOST=localhost
SMTP_PORT=1025

# Stand-ins: nothing leaves your machine
AI_PROVIDER=fake
ADO_API=fake
GITHUB_API=fake
JIRA_API=fake
```

`npm run start:api` does not read this file by itself, so the commands below pass it with `--env-file .env`. Settings from the shell win over the file: don't put `export DATABASE_URL=...` in `~/.bashrc`.

The web app needs no settings: `apps/web/src/app/app-settings.ts` already points at these addresses.

## 8. First start

```bash
# Terminal: API
npm run start:dev -w apps/api -- --env-file .env
```

```bash
# Terminal: web app
npm run start:web
```

```bash
# Terminal: check
curl -s http://localhost:3000/api/v1/health     # {"status":"ok"}
curl -sI http://localhost:4200 | head -1        # HTTP/1.1 200 OK
```

Expected: `Nest application successfully started`, then `Local: http://localhost:4200/`.

Open http://localhost:4200, choose **Sign in** and use `alice` / `alice-dev` (Acme Bank) or `bob` / `bob-dev` (Globex Insurance). Alice sees *Instant payments* and *Mobile onboarding*; Bob sees only *Claims portal*.

## 9. Debug

```bash
npm run start:dev -w apps/api -- --debug --env-file .env    # Debugger listening on ws://127.0.0.1:9229/...
```

Create `.vscode/launch.json`:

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

**Try it.** Open `apps/api/src/projects/projects.controller.ts`, click left of a line inside a `@Get()` method to set a breakpoint, start **Attach to the API**, then reload http://localhost:4200. The editor stops on that line. For the web app, start **Web app in Chrome** and set a breakpoint in any `.ts` file of `apps/web/src/app`.

If the watcher stops with `ENOSPC: System limit for number of file watchers reached`:

```bash
echo 'fs.inotify.max_user_watches=524288' | sudo tee /etc/sysctl.d/60-watchers.conf && sudo sysctl --system
```

## 10. Test

```bash
npm test -w apps/web                               # 27 files, 162 tests, about 20 seconds
npm test -w apps/api                               # 93 files, 1,376 tests, 3 to 4 minutes
npm run typecheck -w apps/api
npm run build -w apps/web
npx playwright install --with-deps chromium        # once
node apps/web/e2e/a11y-perf.mjs                    # accessibility and page speed in a real browser
```

The API tests drop and recreate the database `delivery_platform_test`; your development data is not touched. One file: `cd apps/api && npx vitest run test/api-isolation.spec.ts`.

What each kind of test covers is in [Testing and quality](../operations/02-testing-and-quality-assurance.md).

## 11. Build and check the result

```bash
npm run build
ls -l apps/api/dist/main.js apps/web/dist/web/browser/index.html
cd apps/api && node --env-file=.env dist/main.js     # the compiled API; stop the development one first
```

**Prepare for deployment.** Servers run container images built from a commit by the pipeline. Your part ends with a pull request whose CI checks are green. Then follow the [Azure](../deployment/01-azure-deployment.md) or [OVHcloud](../deployment/02-ovhcloud-deployment.md) guide.

## 12. Daily use

| Step | Command (in the repository) |
|---|---|
| 1. Clone | `git clone git@github.com:dgouissem/agilvio.git` (once) |
| 2. Dependencies | `npm ci` after each pull that changes `package-lock.json` |
| 3. Settings | `apps/api/.env` (once) |
| 4. Database | `systemctl is-active postgresql` |
| 5. Migrations | `npm run db:migrate` after each pull |
| 6. Start | Keycloak, Azurite, Mailpit, API, web app |
| 7. Debug | add `--debug` to the API command |
| 8. Unit tests | `npm test -w apps/web` |
| 9. Integration tests | `npm test -w apps/api` |
| 10. End-to-end | `npm run build -w apps/web && node apps/web/e2e/a11y-perf.mjs` |
| 11. Logs | read each terminal; `sudo tail -f /var/log/postgresql/postgresql-16-main.log`; emails at http://localhost:8025 |
| 12. Build | `npm run build` |
| 13. Check the build | `ls apps/api/dist/main.js apps/web/dist/web/browser/index.html` |
| 14. Deploy | push, open a pull request, wait for CI |

**Stop:** Ctrl+C in each terminal; `sudo systemctl stop postgresql` for the database.

**Optional: Keycloak, Azurite and Mailpit as services of your user**, so that they don't need terminals. For Mailpit, for example:

```bash
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/dp-mailpit.service <<'EOF'
[Unit]
Description=Mailpit for the Delivery Platform
[Service]
ExecStart=%h/.local/bin/mailpit
Restart=on-failure
[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload && systemctl --user enable --now dp-mailpit
journalctl --user -u dp-mailpit -f          # its log
```

For Keycloak use `ExecStart=%h/dev/tools/keycloak-26.8.3/bin/kc.sh start-dev --import-realm`.

**Watch memory and processor use:** `systemctl --user status dp-mailpit`, or `top -p "$(pgrep -d, node)"`.

**Start again with an empty database:**

```bash
sudo -u postgres psql -c "DROP DATABASE delivery_platform WITH (FORCE)" -c "CREATE DATABASE delivery_platform OWNER dp_owner"
npm run db:migrate && npm run db:seed-dev -w apps/api
```

**A new migration:** they are written by hand. Add `apps/api/prisma/migrations/<date>_<name>/migration.sql`, follow [the rules for new tables](../../../README.md#rules-for-new-code), then run `db:migrate`. Don't run `prisma migrate dev` or `prisma db push`: they drop the hand-written parts.

## 13. Problems

| What you see | Why | What to do |
|---|---|---|
| `password authentication failed for user "dp_api"` | `init.sql` was not run, or another PostgreSQL answers on 5432 | `pg_lsclusters`; run [step 4](#4-create-the-database) on the cluster on port 5432 |
| `permission denied to create database` in the API tests | `dp_owner` lacks `CREATEDB` | The second command of [step 4](#4-create-the-database) |
| `node: command not found` in a new terminal | nvm is not loaded | `exec bash`, then `nvm use` |
| `EACCES` during `npm` | Files of root in the folder | [Ownership](#3-get-the-code) |
| Keycloak: `Unsupported class file version` | Old Java first | `sudo update-alternatives --config java`, choose 21 |
| Files stay "being checked" | The API runs without `.env` | Start it with `--env-file .env` |

More in [Troubleshooting](../operations/01-troubleshooting.md).

## Security notes

- The passwords in `init.sql`, the realm file and `.env` are public development values. Never use them anywhere else.
- PostgreSQL on Ubuntu listens on `localhost` only. Keep it that way, and keep `ufw` on if your machine moves between networks: `sudo ufw enable`.
- `.env` is in `.gitignore`. Check with `git status` before each commit.

## References

- [PostgreSQL on Ubuntu](https://www.postgresql.org/download/linux/ubuntu/) · [nvm](https://github.com/nvm-sh/nvm) · [Keycloak getting started](https://www.keycloak.org/getting-started/getting-started-zip) · [Azurite](https://learn.microsoft.com/azure/storage/common/storage-use-azurite) · [Mailpit](https://mailpit.axllent.org/docs/) · [GitHub SSH keys](https://docs.github.com/authentication/connecting-to-github-with-ssh)
