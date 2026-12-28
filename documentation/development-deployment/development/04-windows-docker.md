# Windows with Docker Desktop

Docker Desktop runs **Linux containers** inside a small Linux system (WSL 2) on your Windows machine. The code, Node and the terminal also live in that Linux system. Only the browser, VS Code's window and Docker Desktop are Windows programs. Allow 20 to 30 minutes.

> **How this guide was checked.** The commands that run inside WSL are those of [Linux with Docker](03-linux-docker.md), which were tested on Ubuntu 24.04. The Windows steps follow the documentation of Microsoft and Docker, and have not been run on a Windows machine yet.

**Three things that are easy to mix up:**

| | What it is | Used here? |
|---|---|---|
| Native Windows | Node, PostgreSQL and Keycloak as Windows programs, no container | No: see [Windows, native](01-windows-native.md) |
| Linux containers in Docker Desktop | Linux programs in WSL 2 | **Yes** |
| Windows containers | Containers with Windows inside | **No.** None of this project's images exist for Windows |

If Docker Desktop's menu says *Switch to Linux containers*, you are in the wrong mode: choose it.

```mermaid
flowchart LR
  subgraph win[Windows 11]
    B[Browser]
    V[VS Code window]
    D[Docker Desktop]
  end
  subgraph wsl[WSL 2]
    subgraph u[Ubuntu 24.04]
      R[~/dev/agilvio]
      N[Node 22]
    end
    E[Docker engine]
  end
  V -- WSL extension --> R
  D --> E
  B -- localhost --> E
  B -- localhost --> N
  R --> E
```

## 1. Prerequisites

| Need | Detail |
|---|---|
| Windows | Windows 11, 25H2 or 26H2, 64-bit, Pro, Enterprise or Education |
| Memory and disk | 16 GB recommended (8 GB minimum), 30 GB free |
| Virtualisation | On in the BIOS or UEFI. Task Manager > Performance > CPU says "Virtualization: Enabled" |
| Licence | Docker Desktop is free for companies with fewer than 250 employees **and** less than USD 10 million of yearly revenue, and for personal use. Others need a paid plan |

Without a licence, install Docker Engine inside Ubuntu instead, exactly as in [Linux with Docker](03-linux-docker.md#1-install-docker). The rest of this page still applies.

## 2. Install

In PowerShell **as administrator**:

```powershell
wsl --install -d Ubuntu-24.04      # turns on the Windows features; restart when asked
```

After the restart, a window asks for a Linux user name and password. Then:

```powershell
wsl --update
wsl --version                      # WSL version 2.1.5 or later
wsl --list --verbose               # Ubuntu-24.04 ... VERSION 2
winget install --id Docker.DockerDesktop --exact
winget install --id Microsoft.VisualStudioCode --exact
code --install-extension ms-vscode-remote.remote-wsl
```

Sign out of Windows and in again. Start **Docker Desktop** and accept its terms, then:

1. **Settings > General**: *Use the WSL 2 based engine* is ticked.
2. **Settings > Resources > WSL integration**: turn on **Ubuntu-24.04**, then *Apply*.

Open **Ubuntu 24.04** from the Start menu. From here on, **every command is typed in that window**:

```bash
docker version --format '{{.Server.Os}}'    # linux
docker compose version                      # v2.x or later
```

**Limit the memory** WSL takes, if Windows becomes slow. In `%UserProfile%\.wslconfig` (a Windows file), then `wsl --shutdown`:

```ini
[wsl2]
memory=8GB
processors=4
```

## 3. Put the code inside Linux

```bash
sudo apt update && sudo apt install -y git curl
git config --global core.autocrlf input
mkdir -p ~/dev && cd ~/dev               # not /mnt/c/...
git clone https://github.com/dgouissem/agilvio.git
cd agilvio
code .                                    # VS Code opens, "WSL: Ubuntu-24.04" at the bottom left
```

**Why not in `C:\`?** Files under `/mnt/c` cross from one system to the other at each access. Installing packages becomes many times slower, and changes to a file are not noticed, so nothing reloads. From Windows Explorer, your Linux files are at `\\wsl.localhost\Ubuntu-24.04\home\<USER>\dev`.

**Git sign-in.** To use the account that Git for Windows already knows:

```bash
git config --global credential.helper "/mnt/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe"
```

## 4. Start the platform

Continue with [Linux with Docker, step 3 (option A)](03-linux-docker.md#3-option-a-services-in-containers-node-on-the-machine) or [step 4 (option B)](03-linux-docker.md#4-option-b-everything-in-containers), in the Ubuntu window. Skip its steps 1 and 2. In short, for option A:

```bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh -o /tmp/nvm-install.sh
bash /tmp/nvm-install.sh && exec bash
nvm install && npm ci
docker compose -f infra/docker-compose.yml up -d
docker compose -f infra/docker-compose.yml exec postgres psql -U postgres -c "ALTER ROLE dp_owner CREATEDB"
# create apps/api/.env as shown in the Linux guide, step 3
npm run db:migrate && npm run db:seed-dev -w apps/api
npm run start:dev -w apps/api -- --debug --env-file .env     # terminal 1
npm run start:web                                            # terminal 2
```

Open http://localhost:4200 in your Windows browser: WSL passes `localhost` on. Sign in as `alice` / `alice-dev`.

## 5. Networks and volumes

- `localhost` in Windows reaches the ports published in WSL. The reverse is not true by default: a program running on Windows, such as a PostgreSQL service, is not `localhost` for Linux.
- Stop a PostgreSQL installed in Windows before you start, because both want port 5432. In PowerShell as administrator: `Stop-Service postgresql*`.
- Volumes live in Docker Desktop's virtual disk. Resetting Docker Desktop to factory settings erases them.
- With a company VPN, if downloads or `localhost` fail, add `networkingMode=mirrored` under `[wsl2]` in `.wslconfig`, then `wsl --shutdown`.

## 6. Debug

Open the folder with `code .` **from Ubuntu**, so that VS Code works inside WSL. Its extensions are installed separately there: choose *Install in WSL* for Angular, Prisma, Vitest and Prettier.

Use the `launch.json` of the [Linux guide](03-linux-docker.md#6-debug). *Attach to the API* works as it is; *Web app in Chrome* starts the Windows Chrome.

## 7. Test and build

All commands of [Test](03-linux-docker.md#7-test) and [Build](03-linux-docker.md#10-build-and-check-the-result) work in the Ubuntu window, including the API tests, which need a change on native Windows. Chromium for the end-to-end checks runs inside Ubuntu and shows no window.

## 8. The full workflow

| Step | Where | Command |
|---|---|---|
| 1. Clone | Ubuntu | `git clone ...` in `~/dev` |
| 2. Dependencies | Ubuntu | `nvm install && npm ci` |
| 3. Settings | Ubuntu | `apps/api/.env` |
| 4. Database | Ubuntu | `docker compose -f infra/docker-compose.yml up -d` |
| 5. Migrations and data | Ubuntu | `npm run db:migrate && npm run db:seed-dev -w apps/api` |
| 6. Start | Ubuntu, two windows | `npm run start:dev -w apps/api -- --env-file .env`, `npm run start:web` |
| 7. Debug | VS Code in WSL mode | add `--debug`, then *Attach to the API* |
| 8. Unit tests | Ubuntu | `npm test -w apps/web`: 162 passed |
| 9. Integration tests | Ubuntu | `npm test -w apps/api`: 1,376 passed |
| 10. End-to-end | Ubuntu | `npm run build -w apps/web && npx playwright install --with-deps chromium && node apps/web/e2e/a11y-perf.mjs` |
| 11. Logs | Ubuntu or Docker Desktop's *Containers* page | `docker compose -f infra/docker-compose.yml logs -f` |
| 12. Build | Ubuntu | `npm run build` |
| 13. Check the build | Ubuntu | `ls apps/api/dist/main.js apps/web/dist/web/browser/index.html` |
| 14. Deploy | GitHub | pull request, green CI, then the [Azure](../deployment/01-azure-deployment.md) or [OVHcloud](../deployment/02-ovhcloud-deployment.md) guide |

## 9. Problems

| What you see | Why | What to do |
|---|---|---|
| `docker: command not found` in Ubuntu | WSL integration is off | [Step 2](#2-install) |
| `no matching manifest for windows/amd64` | Windows containers mode | Docker Desktop's menu: *Switch to Linux containers* |
| Nothing reloads after a change; everything is slow | The code is in `/mnt/c` | [Step 3](#3-put-the-code-inside-linux) |
| `/bin/sh^M: bad interpreter` | Windows line endings | `git config core.autocrlf input`; with no pending changes: `git rm -rq --cached . && git reset --hard` |
| `WSL 2 requires an update` or error `0x80370102` | Old WSL, or virtualisation is off | `wsl --update`; turn virtualisation on in the BIOS |
| `address already in use` on 5432 | PostgreSQL for Windows is running | `Stop-Service postgresql*` |
| The clock is wrong after sleep, and sign-in fails | WSL's clock stopped | `wsl --shutdown`, then start again |
| Windows runs out of memory | WSL has no limit | `.wslconfig`, [step 2](#2-install) |

More in [Troubleshooting](../operations/01-troubleshooting.md).

## References

- [Install Docker Desktop on Windows](https://docs.docker.com/desktop/setup/install/windows-install/) · [Docker Desktop and WSL 2](https://docs.docker.com/desktop/features/wsl/) · [Install WSL](https://learn.microsoft.com/windows/wsl/install) · [Working across file systems](https://learn.microsoft.com/windows/wsl/filesystems) · [.wslconfig](https://learn.microsoft.com/windows/wsl/wsl-config) · [VS Code in WSL](https://code.visualstudio.com/docs/remote/wsl)
