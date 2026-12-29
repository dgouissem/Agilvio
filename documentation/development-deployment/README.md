# Development and deployment guides

How to run, test and deploy the Delivery Platform, on Windows, Linux, Docker, Azure and OVHcloud.

**In a hurry?**

| I want to | Go to |
|---|---|
| Run it on my machine | [Linux with Docker](development/03-linux-docker.md), or [Windows with Docker](development/04-windows-docker.md) |
| Put it online | [Azure](deployment/01-azure-deployment.md) (recommended) or [OVHcloud](deployment/02-ovhcloud-deployment.md) |
| Fix something | [Troubleshooting](operations/01-troubleshooting.md) |

## The project

The Delivery Platform guides teams through a 12-stage Agile delivery lifecycle: business requests, epics, features, specifications, user stories and what follows, with reviews, approvals, an audit log and optional AI help. Several companies share one installation, and the database itself keeps their data apart. It connects to Azure DevOps, Jira and GitHub.

**These guides aim to** let a new developer start on day one, let an operator deploy without asking around, and make each result repeatable.

## Architecture in short

```mermaid
flowchart LR
  B[Browser] --> W[Web app\nAngular 22]
  B --> A[API\nNestJS 12, Node 24]
  B --> K[Keycloak 26\nsign-in]
  A --> D[(PostgreSQL 16)]
  K --> D
  A --> S[(Azure Blob Storage\n+ virus scan)]
  A --> V[Azure Key Vault]
  A --> M[SMTP]
  A -.-> T[Azure DevOps, Jira,\nGitHub, AI: optional]
```

Three programs run: the web app, the API (with its background jobs) and Keycloak. The details, all settings and the issues found are in [Application architecture](architecture/01-application-architecture.md).

## All documents

| Area | Document | For |
|---|---|---|
| **Architecture** | [1. Application architecture](architecture/01-application-architecture.md) | How it is built, every setting, known issues |
| | [2. Development architecture](architecture/02-development-architecture.md) | Which development set-up to choose |
| | [3. Deployment architecture](architecture/03-deployment-architecture.md) | What runs in the cloud, and what happens when a part fails |
| | [4. Cloud comparison](architecture/04-cloud-comparison.md) | Azure or OVHcloud, with costs |
| **Development** | [1. Windows, native](development/01-windows-native.md) | Windows without Docker |
| | [2. Linux, native](development/02-linux-native.md) | Ubuntu without Docker |
| | [3. Linux with Docker](development/03-linux-docker.md) | **Recommended** |
| | [4. Windows with Docker](development/04-windows-docker.md) | Docker Desktop and WSL 2 |
| **Deployment** | [1. Azure](deployment/01-azure-deployment.md) | **Recommended** |
| | [2. OVHcloud](deployment/02-ovhcloud-deployment.md) | Lower dependence on a US provider |
| **Operations** | [1. Troubleshooting](operations/01-troubleshooting.md) | Something doesn't work |
| | [2. Testing and quality](operations/02-testing-and-quality-assurance.md) | Before each pull request and release |
| | [3. Security and hardening](operations/03-security-and-hardening.md) | Rules, changing secrets, incidents |
| | [4. Backup and recovery](operations/04-backup-and-recovery.md) | Before you need it |

**Reading order**

- **New developer:** this page, [Development architecture](architecture/02-development-architecture.md), one development guide, [Testing](operations/02-testing-and-quality-assurance.md), then [Application architecture](architecture/01-application-architecture.md).
- **Operator:** [Application](architecture/01-application-architecture.md) and [Deployment architecture](architecture/03-deployment-architecture.md), [Cloud comparison](architecture/04-cloud-comparison.md), one deployment guide, then all four operations pages.
- **Decision maker:** [Cloud comparison](architecture/04-cloud-comparison.md).

## Recommended

| | Choice | Why |
|---|---|---|
| **Development** | Linux with Docker, option A: services in containers, Node on the machine. On Windows, the same inside WSL 2 | Quick start, easy debugging, same versions for everyone |
| **Deployment** | Azure Container Apps in France Central, with managed PostgreSQL | The code already needs three Azure services; least work; no single server that can stop everything |

## Prerequisites

| For | You need |
|---|---|
| Development | Git, 8 GB of memory (16 recommended), 10 to 30 GB of disk, and the programs of your guide |
| Azure | A subscription with the role Owner, a domain name, an SMTP account |
| OVHcloud | A Public Cloud project, a domain name, an SMTP account, **and** a small Azure subscription |
| Pipeline | Admin rights on the GitHub repository |

**Versions used**

| Part | Version | Note |
|---|---|---|
| Node.js | 24 LTS, 24.15 or later | Security fixes until April 2028 |
| PostgreSQL | 16 | |
| Keycloak | 26.8.3 | Needs Java 21 when installed natively |
| Azurite, Mailpit | 3.38.0, 1.35 | Development only |
| Docker Engine, Compose | 29, v2 or later | |
| Ubuntu | 24.04 LTS | Reference for Linux, WSL and the OVHcloud server |
| Windows | 11, 25H2 or 26H2 | |
| Azure CLI, Terraform | 2.80 or later, 1.9 or later | Deployment only |

## Development environments compared

| | Windows native | Linux native | Linux + Docker | Windows + Docker |
|---|---|---|---|---|
| First set-up (estimate) | 45 to 60 min | 30 to 45 min | 10 to 15 min | 20 to 30 min |
| Programs to install | 6 | 5 | 1 or 2 | 2 |
| All tests run | Yes | Yes | Yes | Yes, in WSL |
| Same service versions for all | By hand | By hand | Yes | Yes |
| Tried for this guide | Partly: tests, database and API | Yes | Yes | Linux part yes, Windows part no |

## Development workflow

1. Clone, and install the dependencies.
2. Set up the settings and the database, then add the tables and test data.
3. Start the services, the API and the web app.
4. Sign in as `alice` / `alice-dev` (Acme Bank) or `bob` / `bob-dev` (Globex Insurance).
5. Change the code on a branch; pages and API reload by themselves. Use the debugger when needed.
6. Run the web, API and end-to-end tests.
7. Build, and check the result.
8. Open a pull request. CI repeats the checks.

Each guide has the 14 steps in a table, with the exact commands.

## Deployment workflow

```mermaid
flowchart LR
  A[Green pull request] --> B[Merge to main] --> C[Build images\ntag = commit]
  C --> D[Staging: migrate, start, check] --> E[Release check by hand]
  E --> F{Approval} --> G[Production: same commit]
  G -.problem.-> H[Go back to the tag before]
```

| | Development | Test | Staging | Production |
|---|---|---|---|---|
| Purpose | Write code | Automatic checks | Try the exact release | Real companies |
| Data | Made up | Made by the tests | Made up | Real |
| Secrets | Public values | Public values | Own set | Own set |

**The first deployment needs people:** cloud accounts and payment, DNS records, an SMTP account with a verified sender, GitHub environments with reviewers, and the first Keycloak administrator. The guides say when.

## When something doesn't work

| Problem | Go to |
|---|---|
| I don't know where it fails | [The first five minutes](operations/01-troubleshooting.md#the-first-five-minutes) |
| The API doesn't start | [The API does not start](operations/01-troubleshooting.md#the-api-does-not-start) |
| I can't sign in | [Sign-in](operations/01-troubleshooting.md#sign-in) |
| A migration failed | [Database and migrations](operations/01-troubleshooting.md#database-and-migrations) |
| Files never open | [Attachments](operations/01-troubleshooting.md#attachments) |
| A release is broken | [Azure](deployment/01-azure-deployment.md#11-rollback-and-recovery), [OVHcloud](deployment/02-ovhcloud-deployment.md#15-backup-rollback-and-recovery) |
| A company asks for its data | [Export or deletion](operations/04-backup-and-recovery.md#a-companys-export-or-deletion) |
| Data is lost | [Which recovery](operations/04-backup-and-recovery.md#which-recovery) |
| Something was attacked or leaked | [After an incident](operations/03-security-and-hardening.md#after-an-incident) |

## How far these guides were checked

On 28 and 29 December 2026: the Linux and Docker guides were run, all 1,538 tests passed, and the production images were started together behind HTTPS on one machine, with sign-in, migrations and an automatic step back. **Not done:** a real deployment to Azure or OVHcloud, and the complete Windows guides (on 29 December, the database, API and tests ran on Windows). The note at the top of each guide says exactly what was tried.

## Keeping them right

- **A change in the code that changes a step here belongs in the same pull request:** a new setting, service, port, version or script.
- The settings reference follows `apps/api/src/config.ts`.
- The Docker, Azure, OVHcloud and pipeline files are in the repository (`infra`, `scripts`, `.github/workflows`), and the guides link to them. Don't copy them into the guides.
- After each first try of a guide on a new machine or cloud, correct what differed, and the note at its top.
- Every quarter: look at the versions above, the prices and the links.
- Never write a real password, key, token or certificate in these pages. Use `<PLACEHOLDERS>` and `example.com`.

## Related documents

[Main README](../../README.md) · [Quality checks](../../docs/quality-checks.md) · [AI help](../../docs/ai.md) · [Azure DevOps](../../docs/azure-devops.md) · [Jira](../../docs/jira.md) · [GitHub](../../docs/github.md) · [Company data](../../docs/company-data.md) · [Languages](../../docs/languages.md) · [Architecture decisions](../../docs/adr)
