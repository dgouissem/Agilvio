# Windows, native (no Docker)

Everything runs as ordinary Windows programs. Allow 45 to 60 minutes.

> **How this guide was checked.** The Node, database, Keycloak, Azurite and Mailpit steps were run on Linux with the same versions. The Windows-only parts (winget, PowerShell, services, the hosts file) follow the official documentation but have not been run on a Windows machine yet. Please report what differs.
>
> If you may use Docker Desktop, [Windows with Docker](04-windows-docker.md) is quicker and has fewer surprises.

**On this page:** [Prerequisites](#1-prerequisites) · [Install](#2-install-the-programs) · [Code](#3-get-the-code) · [Database](#4-create-the-database) · [Keycloak](#5-keycloak) · [Storage and email](#6-storage-and-email) · [Settings](#7-settings) · [First start](#8-first-start) · [Debug](#9-debug) · [Test](#10-test) · [Build](#11-build-and-check-the-result) · [Daily use](#12-daily-use) · [Problems](#13-problems)

## 1. Prerequisites

| Need | Detail |
|---|---|
| Windows | Windows 11 version 25H2 or 26H2, 64-bit. 24H2 Home and Pro stopped getting updates in October 2026 |
| Memory and disk | 16 GB recommended (8 GB works), 10 GB free |
| Rights | An administrator account for the installations |
| Free ports | 3000, 4200, 5432, 8025, 1025, 8080, 9229, 10000 |
| Windows features | None: WSL, Hyper-V and containers are not used |

Open **Windows Terminal** with PowerShell as administrator, and check:

```powershell
winver                       # opens a window with the Windows version
winget --version             # v1.9 or later expected
# Prints nothing when every port is free:
Get-NetTCPConnection -State Listen -LocalPort 3000,4200,5432,8025,1025,8080,9229,10000 -ErrorAction SilentlyContinue
```

If `winget` is missing, install **App Installer** from the Microsoft Store.

## 2. Install the programs

Install in this order, in the administrator window:

```powershell
winget install --id Git.Git --exact
winget install --id OpenJS.NodeJS.22 --exact
winget install --id EclipseAdoptium.Temurin.21.JDK --exact
winget install --id PostgreSQL.PostgreSQL.16 --exact --interactive
winget install --id axllent.mailpit --exact
winget install --id Microsoft.VisualStudioCode --exact
```

| Program | Why | Version |
|---|---|---|
| Git | The code | 2.40 or later |
| Node.js | Web app and API | 22 LTS |
| Temurin JDK | Keycloak needs Java | 21 |
| PostgreSQL | Database | 16 |
| Mailpit | Catches emails | 1.35 |
| VS Code | Editor and debugger | any recent |

The PostgreSQL installer asks for a **password for the `postgres` user**: choose one and remember it. Keep port 5432, and untick Stack Builder at the end.

Put `psql` on your PATH, and allow long file paths, which `node_modules` needs:

```powershell
$pg = 'C:\Program Files\PostgreSQL\16\bin'
$user = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($user -notlike "*$pg*") { [Environment]::SetEnvironmentVariable('Path', "$user;$pg", 'User') }
New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force
```

**Close the terminal and open a new, normal one** (not administrator), so that the new PATH is used. Check:

```powershell
git --version      # git version 2.x
node --version     # v22.x
npm.cmd --version  # 10.x
java -version      # openjdk version "21...."
psql --version     # psql (PostgreSQL) 16.x
Get-Service postgresql*   # Status: Running
```

> **Why `npm.cmd` and `npx.cmd`?** PowerShell prefers the scripts `npm.ps1` and `npx.ps1`. Windows may refuse to run them ("running scripts is disabled"), and PowerShell can swallow the `--` in `npm run x -- --option`. The `.cmd` versions have neither problem.

VS Code extensions:

```powershell
code --install-extension Angular.ng-template
code --install-extension Prisma.prisma
code --install-extension vitest.explorer
code --install-extension esbenp.prettier-vscode
```

## 3. Get the code

Use a short path outside OneDrive, because OneDrive locks files while it syncs them:

```powershell
git config --global core.autocrlf input   # keep Linux line endings, so scripts also work in containers
git config --global core.longpaths true
New-Item -ItemType Directory -Force C:\dev | Out-Null
Set-Location C:\dev
git clone https://github.com/dgouissem/agilvio.git
Set-Location agilvio
npm.cmd ci
```

`npm ci` installs exactly the versions in `package-lock.json`, then creates the Prisma client. Expected: `added ... packages`, no line that starts with `npm error`.

## 4. Create the database

`init.sql` creates the three roles and the database. The second command is for the automatic tests, which recreate their own database:

```powershell
psql -U postgres -h localhost -v ON_ERROR_STOP=1 -f infra/postgres/init.sql
psql -U postgres -h localhost -c "ALTER ROLE dp_owner CREATEDB"
```

Each asks for the `postgres` password. Expected: `CREATE ROLE` three times, `CREATE DATABASE`, then `ALTER ROLE`.

Create the tables and the test data (two companies, three projects):

```powershell
npm.cmd run db:migrate
npm.cmd run db:seed-dev -w apps/api
```

Expected: `All migrations have been successfully applied.`, then `Acme Bank: 2 projects` and `Globex Insurance: 1 projects`. Both commands can be run again safely.

## 5. Keycloak

```powershell
New-Item -ItemType Directory -Force C:\dev\tools | Out-Null
Set-Location C:\dev\tools
$v = '26.8.3'
Invoke-WebRequest "https://github.com/keycloak/keycloak/releases/download/$v/keycloak-$v.zip" -OutFile keycloak.zip
Expand-Archive keycloak.zip -DestinationPath .
New-Item -ItemType Directory -Force "keycloak-$v\data\import" | Out-Null
Copy-Item C:\dev\agilvio\infra\keycloak\realm-*.json "keycloak-$v\data\import\"
```

The realm sends its emails to a machine called `mailpit`. Give your own machine that name (**administrator** window):

```powershell
Add-Content -Path "$env:SystemRoot\System32\drivers\etc\hosts" -Value "`r`n127.0.0.1 mailpit"
Resolve-DnsName mailpit   # 127.0.0.1
```

Start it in its own terminal tab:

```powershell
Set-Location C:\dev\tools\keycloak-26.8.3
$env:KC_BOOTSTRAP_ADMIN_USERNAME = 'admin'
$env:KC_BOOTSTRAP_ADMIN_PASSWORD = 'admin'
.\bin\kc.bat start-dev --import-realm
```

Wait for `Listening on: http://localhost:8080`. Check from another tab:

```powershell
(Invoke-RestMethod http://localhost:8080/realms/delivery-platform/.well-known/openid-configuration).issuer
# http://localhost:8080/realms/delivery-platform
```

The realm is imported only when it does not exist yet. To load a changed realm file, stop Keycloak, delete `data\h2` in its folder and start it again.

## 6. Storage and email

Each in its own terminal tab:

```powershell
npm.cmd install --global azurite@3.38.0     # once
azurite-blob.cmd --blobHost 127.0.0.1 --location C:\dev\tools\azurite --disableTelemetry
```

```powershell
mailpit
```

Expected: `Azurite Blob service is successfully listening at http://127.0.0.1:10000`, and Mailpit's page at http://localhost:8025.

## 7. Settings

Create `apps/api/.env` with this content:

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

`npm run start:api` does not read this file by itself, so the commands below pass it with `--env-file .env`.

The web app needs no settings: `apps/web/src/app/app-settings.ts` already points at these addresses.

## 8. First start

Three more tabs, from `C:\dev\agilvio`:

```powershell
# Tab: API
Set-Location C:\dev\agilvio\apps\api
npx.cmd nest start --watch --env-file .env
```

```powershell
# Tab: web app
Set-Location C:\dev\agilvio
npm.cmd run start:web
```

```powershell
# Tab: check
Invoke-RestMethod http://localhost:3000/api/v1/health    # status: ok
```

Expected: `Nest application successfully started`, then `Local: http://localhost:4200/`.

Open http://localhost:4200, choose **Sign in** and use `alice` / `alice-dev` (Acme Bank) or `bob` / `bob-dev` (Globex Insurance). Alice sees *Instant payments* and *Mobile onboarding*; Bob sees only *Claims portal*.

Windows may ask about the firewall for Node.js or Java: choose **Cancel**. Everything is used from this machine only.

## 9. Debug

Start the API with the debugger open:

```powershell
Set-Location C:\dev\agilvio\apps\api
npx.cmd nest start --watch --debug --env-file .env    # Debugger listening on ws://127.0.0.1:9229/...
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

## 10. Test

```powershell
Set-Location C:\dev\agilvio
npm.cmd test -w apps/web          # 162 tests, about 20 seconds
npm.cmd run build -w apps/web     # needed before the next line
npx.cmd playwright install chromium
node apps/web/e2e/a11y-perf.mjs   # accessibility and page speed in a real browser
npm.cmd run typecheck -w apps/api
```

### API tests on Windows

`npm test -w apps/api` stops at once with `spawnSync npx ENOENT`. The test set-up starts `npx` in a way that works on Linux only. Two ways round it:

- **Recommended:** run the API tests in WSL or Docker ([guide](04-windows-docker.md)), or let CI run them on your pull request.
- **On your machine:** in `apps/api/test/global-setup.ts`, add one line to the options of `execFileSync`, and don't commit it unless the team agrees to keep it:

  ```ts
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl },
    stdio: 'pipe',
    shell: process.platform === 'win32', // npx is npx.cmd on Windows
  });
  ```

  Then `npm.cmd test -w apps/api` (about 1,380 tests, 3 to 4 minutes). For one file: `npx.cmd vitest run test/api-isolation.spec.ts` from `apps\api`.

`node scripts/licence-check.mjs` has the same limit; CI runs it on Linux.

What each kind of test covers is in [Testing and quality](../operations/02-testing-and-quality-assurance.md).

## 11. Build and check the result

```powershell
npm.cmd run build
Test-Path apps\api\dist\main.js                 # True
Test-Path apps\web\dist\web\browser\index.html  # True
# The compiled API starts (stop the development one first):
Set-Location apps\api
node --env-file=.env dist/main.js
```

**Prepare for deployment.** Don't deploy files built on Windows: the servers run Linux containers, built from a commit by the pipeline. Your part ends with a pull request whose CI checks are green. Then follow the [Azure](../deployment/01-azure-deployment.md) or [OVHcloud](../deployment/02-ovhcloud-deployment.md) guide.

## 12. Daily use

| Step | Command (PowerShell, in the repository) |
|---|---|
| 1. Clone | `git clone https://github.com/dgouissem/agilvio.git` (once) |
| 2. Dependencies | `npm.cmd ci` after each pull that changes `package-lock.json` |
| 3. Settings | `apps/api/.env` (once) |
| 4. Database | `Get-Service postgresql*` shows Running |
| 5. Migrations | `npm.cmd run db:migrate` after each pull |
| 6. Start | Keycloak, Azurite, Mailpit, API, web app, each in a tab |
| 7. Debug | add `--debug` to the API command |
| 8. Unit tests | `npm.cmd test -w apps/web` |
| 9. Integration tests | [API tests](#api-tests-on-windows) |
| 10. End-to-end | `npm.cmd run build -w apps/web; node apps/web/e2e/a11y-perf.mjs` |
| 11. Logs | read each tab; emails at http://localhost:8025 |
| 12. Build | `npm.cmd run build` |
| 13. Check the build | the two `Test-Path` lines above |
| 14. Deploy | push, open a pull request, wait for CI |

**Stop:** Ctrl+C in each tab. PostgreSQL goes on as a service; `Stop-Service postgresql-x64-16` (administrator) stops it.

**Start again with an empty database:**

```powershell
psql -U postgres -h localhost -c "DROP DATABASE delivery_platform WITH (FORCE)" -c "CREATE DATABASE delivery_platform OWNER dp_owner"
npm.cmd run db:migrate
npm.cmd run db:seed-dev -w apps/api
```

**A new migration:** they are written by hand. Add `apps/api/prisma/migrations/<date>_<name>/migration.sql`, follow [the rules for new tables](../../../README.md#rules-for-new-code), then run `db:migrate`. Don't run `prisma migrate dev` or `prisma db push`: they drop the hand-written parts.

## 13. Problems

| What you see | Why | What to do |
|---|---|---|
| `running scripts is disabled on this system` | PowerShell picked `npm.ps1` | Use `npm.cmd`, `npx.cmd` |
| `EBUSY` or `EPERM` during `npm ci` | Antivirus, OneDrive or a running Node process holds a file | Stop the API and web app; keep the code in `C:\dev` |
| `'psql' is not recognized` | Old PATH | Open a new terminal |
| `kc.bat` says `JAVA_HOME` or shows an old Java | Another Java comes first | `$env:JAVA_HOME = (Get-ChildItem 'C:\Program Files\Eclipse Adoptium' -Filter 'jdk-21*')[0].FullName` |
| Invitation fails with a Keycloak email error | `mailpit` is not in the hosts file, or Mailpit is not running | [Step 5](#5-keycloak), [step 6](#6-storage-and-email) |
| Files stay "being checked" | The API runs without `.env` | Start it with `--env-file .env` |
| Port already used | A program is on it | `Get-Process -Id (Get-NetTCPConnection -LocalPort 3000 -State Listen).OwningProcess` |

More in [Troubleshooting](../operations/01-troubleshooting.md).

## Security notes

- The passwords in `init.sql`, the realm file and `.env` are public development values. Never use them anywhere else.
- Keep real customer data off development machines.
- `.env` is in `.gitignore`. Check with `git status` before each commit.

## References

- [winget](https://learn.microsoft.com/windows/package-manager/winget/) · [Windows 11 support dates](https://learn.microsoft.com/lifecycle/products/windows-11-home-and-pro) · [PostgreSQL on Windows](https://www.postgresql.org/download/windows/) · [Keycloak getting started](https://www.keycloak.org/getting-started/getting-started-zip) · [Azurite](https://learn.microsoft.com/azure/storage/common/storage-use-azurite) · [Mailpit](https://mailpit.axllent.org/docs/)
