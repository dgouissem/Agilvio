# Application architecture

What the Delivery Platform is made of, what it needs to run, and every setting it reads. All of it comes from the code at the version this guide was written for; the file names say where to check.

**On this page:** [Overview](#overview) · [Technologies](#technologies) · [Database](#database-and-company-isolation) · [Sign-in and rights](#sign-in-and-rights) · [External services](#external-services) · [Settings](#settings-reference) · [Things that shape a deployment](#facts-that-shape-every-deployment) · [Compatibility](#compatibility-issues-found)

## Overview

The repository is one npm workspace with two applications:

| Folder | What it is | Runs as |
|---|---|---|
| `apps/web` | Angular single-page application, 22 languages | Static files on a web server; it runs in the browser |
| `apps/api` | NestJS modular monolith, REST under `/api/v1`, plus the background jobs | One Node.js process (several can run side by side) |
| `infra` | Local PostgreSQL, Keycloak, Azurite and Mailpit (Docker Compose), and the Keycloak realm | Development only |

```mermaid
flowchart LR
  B[Browser<br/>Angular app] -->|1 sign in, OpenID Connect + PKCE| K[Keycloak 26.8<br/>realm delivery-platform]
  B -->|2 REST + access token| A[API<br/>NestJS on Node 22]
  B -->|3 download with a 5-minute link| S[(Azure Blob Storage)]
  A -->|checks tokens with the realm keys;<br/>invites people| K
  A -->|role dp_api, row-level security| P[(PostgreSQL 16)]
  K --> KP[(Keycloak database)]
  A -->|attachments| S
  A -->|company integration secrets| V[Azure Key Vault]
  A -->|notifications| M[SMTP server]
  K -->|invitations, password reset| M
  A -.optional.-> X[Azure DevOps, Jira Cloud,<br/>GitHub, AI provider]
```

Three public addresses are needed: one for the web app, one for the API and one for Keycloak. The guides call them `app.example.com`, `api.example.com` and `auth.example.com`.

## Technologies

| Part | Technology | Version | Where it is set |
|---|---|---|---|
| Runtime | Node.js | 22 (`>=22`) | `.nvmrc`, `package.json` `engines` |
| Language | TypeScript | 6.0 | both `package.json` files |
| Web | Angular, Angular Material, Transloco, angular-oauth2-oidc | 22.3, 8.4, 22.0 | `apps/web/package.json` |
| API | NestJS (Express) | 12.7 | `apps/api/package.json` |
| Data access | Prisma with the `pg` driver adapter | 7.10 | `apps/api/prisma` |
| Database | PostgreSQL | 16 | `infra/docker-compose.yml`, CI |
| Sign-in | Keycloak | 26.8.3 | `infra/docker-compose.yml` |
| Files | Azure Blob Storage SDK (Azurite locally) | 12.34 (Azurite 3.38) | `apps/api/src/files` |
| Email | Nodemailer, any SMTP server (Mailpit locally) | 10.6 | `apps/api/src/notifications` |
| Tests | Vitest, Supertest, Playwright, axe-core | 5, 7, 1.63, 4.14 | both applications |

No C or C++ compiler is needed: every package that has native code ships ready-made files for Windows and Linux x64.

> **Plan ahead.** Node.js 22 stops getting security fixes on 30 April 2027. Test the move to Node 24 (supported until April 2028) before then.

## Database and company isolation

One PostgreSQL database and one schema hold every company's data. PostgreSQL itself keeps companies apart with row-level security ([ADR 0001](../../../docs/adr/0001-tenant-isolation.md)). That only works when the database roles are right:

| Role | Can log in | Used by |
|---|---|---|
| `dp_owner` | Yes | Migrations and operator scripts. Owns the tables |
| `dp_app` | No | Group that the security rules and grants name |
| `dp_api` | Yes, member of `dp_app` | The running API. Never the owner, never superuser, never `BYPASSRLS` |

Never point `DATABASE_URL` at `dp_owner` or at an administrator "to make an error go away". The API would then run with more rights than the security review assumed.

- The 50 migrations in `apps/api/prisma/migrations` are plain SQL, some written by hand (policies, triggers, functions). They only go forward: there is no "down" migration.
- No PostgreSQL extension and no superuser is needed.
- Keycloak keeps its own data. Give it its own database (`keycloak`) and role (`dp_keycloak`).

## Sign-in and rights

1. The browser signs in at Keycloak with the Authorization Code flow and PKCE. The web client is public, so there is no secret in the browser. Tokens stay in memory ([ADR 0003](../../../docs/adr/0003-browser-session-model.md)).
2. The API checks each access token: signature (keys from `<OIDC_ISSUER>/protocol/openid-connect/certs`), issuer, audience `delivery-platform-api` and expiry.
3. The `X-Tenant-Id` header says which company the person wants. The server checks the membership ([ADR 0002](../../../docs/adr/0002-active-tenant-resolution.md)), then `@Requires(...)` on each endpoint checks the right.
4. The API also calls Keycloak's admin API as the client `delivery-platform-admin`, to invite and disable people and to connect a company's Microsoft Entra ID.

Every endpoint needs a sign-in except `GET /api/v1/health`.

## External services

| Service | Needed? | Without it |
|---|---|---|
| Azure Blob Storage | Yes in production, for attachments | Uploads fail |
| Microsoft Defender for Storage | Yes in production | Attachments stay "being checked" and never open |
| Azure Key Vault | Yes, as soon as a company connects Azure DevOps or Jira | `SECRET_STORE_NOT_CONFIGURED` |
| SMTP server | Yes, for invitations and notifications | Nobody can be invited |
| AI provider (Azure OpenAI, Mistral or Anthropic) | Optional | AI help stays off |
| Azure DevOps, Jira Cloud, GitHub App | Optional, connected per company | No project tool |

## Settings reference

The API reads only environment variables (`apps/api/src/config.ts`) and refuses to start on a wrong value. The web app has no environment variables: see [the web app's addresses](#the-web-apps-addresses).

### Core

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | none | `production` turns on the [production checks](#production-checks) |
| `PORT` | `3000` | Port of the API |
| `DATABASE_URL` | local `dp_api` | API connection |
| `MIGRATION_DATABASE_URL` | local `dp_owner` | Migrations and scripts only. Never give it to the running API |
| `OIDC_ISSUER` | `http://localhost:8080/realms/delivery-platform` | Realm address. Browsers and the API must both reach it under this exact address |
| `OIDC_AUDIENCE` | `delivery-platform-api` | Expected audience |
| `WEB_ORIGIN` | `http://localhost:4200` | The one address allowed by CORS; also used in emails |
| `API_PUBLIC_URL` | `http://localhost:3000` | Address given to GitHub and Jira for their callbacks |
| `KEYCLOAK_ADMIN_CLIENT_ID` | `delivery-platform-admin` | Service client |
| `KEYCLOAK_ADMIN_CLIENT_SECRET` | development value | **Secret** |
| `INVITATION_CLIENT_ID`, `INVITATION_LIFESPAN_HOURS` | `delivery-platform-web`, `168` | Invitation email |
| `ENTRA_DISCOVERY_URL` | Microsoft's address | Changed only to try Entra sign-in locally |

### Files, secrets and email

| Variable | Default | Meaning |
|---|---|---|
| `AZURE_STORAGE_ACCOUNT_URL` | none | Azure: `https://<account>.blob.core.windows.net`, signed in without a key |
| `AZURE_STORAGE_CONNECTION_STRING` | Azurite's published development key | Used only when the URL above is empty |
| `FILE_SCAN` | `defender` | `skip` for development only |
| `SECRET_STORE` | `keyvault` | `local` (an encrypted file) for development only |
| `AZURE_KEY_VAULT_URL` | none | Vault for the companies' integration secrets |
| `SECRET_STORE_LOCAL_FILE`, `SECRET_STORE_LOCAL_KEY` | `.data/secrets.json`, development key | With `SECRET_STORE=local` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | `localhost`, `1025`, `false` | `SMTP_SECURE=true` means TLS from the start (port 465); `false` means STARTTLS when offered (port 587) |
| `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | none, none, local sender | Password is a **secret** |

`AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_CLIENT_SECRET` are read by Microsoft's library, not by our code. They say which Azure identity to use.

### Background jobs

They run inside the API process. `0` turns one off.

| Variable | Default | Job |
|---|---|---|
| `EMAIL_NOTIFICATION_MINUTES` | `1` | Sends waiting notification emails |
| `REVIEW_REMINDER_MINUTES` | `60` | Reminds late reviewers |
| `SYNC_JOB_SECONDS` | `30` | Sends to and reads from project tools |
| `ADO_READ_BACK_SECONDS` | `120` | Plans read-backs, for every tool |
| `GITHUB_CODE_SCAN_SECONDS` | `300` | Looks for item codes in GitHub |
| `JIRA_KEY_CHECK_HOURS` | `6` | Keeps Jira approvals alive |

### Optional services

| Variables | Details |
|---|---|
| `AI_PROVIDER` (`off` by default), `AI_MODEL`, `AI_API_KEY` (**secret**), `AI_BASE_URL`, `AI_REGION`, `AI_DATA_TERMS_URL`, `AI_DATA_TERMS_VERSION`, `AI_PRICE_INPUT_EUR_PER_MTOK`, `AI_PRICE_OUTPUT_EUR_PER_MTOK`, `AI_TIMEOUT_SECONDS`, `AI_SERVICE_CLIENT_IDS` | [docs/ai.md](../../../docs/ai.md) |
| `GITHUB_API`, `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` (**secret**), `GITHUB_APP_PRIVATE_KEY` (**secret**), `GITHUB_API_URL`, `GITHUB_WEB_URL`, `GITHUB_TIMEOUT_SECONDS` | [docs/github.md](../../../docs/github.md) |
| `JIRA_API`, `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` (**secret**), `JIRA_AUTH_URL`, `JIRA_API_URL`, `JIRA_TIMEOUT_SECONDS` | [docs/jira.md](../../../docs/jira.md) |
| `ADO_API`, `ADO_TIMEOUT_SECONDS` | [docs/azure-devops.md](../../../docs/azure-devops.md) |
| `LINK_CHECK` | [docs/design-links.md](../../../docs/design-links.md) |

### Production checks

With `NODE_ENV=production` the API **refuses to start** when any of these is set: `ADO_API=fake`, `GITHUB_API=fake`, `JIRA_API=fake`, `LINK_CHECK=fake`, `AI_PROVIDER=fake`, `SECRET_STORE=local`, `FILE_SCAN=skip`, or an `API_PUBLIC_URL` that is not `https://`. The message is `Not allowed in production: …`.

### The web app's addresses

`apps/web/src/app/app-settings.ts` holds the API and Keycloak addresses, and they are compiled into the JavaScript. So a deployment needs **one web build per environment**: an image built for staging cannot be used in production. The Dockerfile in the deployment guides fills the addresses in while building.

## Facts that shape every deployment

| Fact | Where it comes from | What it means |
|---|---|---|
| File storage, virus-scan results and company secrets have only an Azure implementation | `azure-file-store.ts`, `secret-store.ts`, and the production checks | Outside Azure, a small Azure storage account and key vault are still needed, or new code. See the [OVHcloud guide](../deployment/02-ovhcloud-deployment.md#what-stays-on-azure-and-why) |
| Background jobs run inside the API | timers in the services | Always keep at least one API instance running: no "scale to zero" |
| Several API instances are safe for sending: jobs are claimed with `FOR UPDATE SKIP LOCKED` and the database refuses a second email for the same event | `sync-jobs.service.ts`, `email-dispatcher.service.ts` | Two or three instances are fine. The late-review reminder has no such lock, so two instances could now and then add the same reminder twice |
| Browsers download attachments straight from Blob Storage | `readUrl` in `azure-file-store.ts` | The storage account must be reachable from the internet; it can't sit behind a private address only |
| `/api/v1/health` answers without asking the database | `health.controller.ts` | It proves that the process runs, not that the database does. Also watch the database and sign-in |
| Logs go to standard output as text | Nest's default logger | Collect the container output. There is no Application Insights or OpenTelemetry code yet |

## Compatibility issues found

| Where | Issue | What to do |
|---|---|---|
| All environments | `apps/api/.env` is **not** read by `npm run start:api`, although the main README suggests copying it. Nothing in the code loads it | Start with `--env-file .env`, as the development guides do |
| All environments | `infra/postgres/init.sql` does not let `dp_owner` create databases, but the API tests recreate `delivery_platform_test` | Run `ALTER ROLE dp_owner CREATEDB` once, on development machines only |
| All environments | `.env.example` leaves out `FILE_SCAN=skip`, `ADO_API=fake` and `GITHUB_API=fake` | Use the `.env` from the development guides |
| Windows, native | `apps/api/test/global-setup.ts` and `scripts/licence-check.mjs` start `npx` and `npm` without a shell. On Windows these are `.cmd` files, which Node refuses to start that way, so the API tests stop at once | [Workaround in the Windows guide](../development/01-windows-native.md#api-tests-on-windows) |
| Docker | The API must reach Keycloak under the same address as the browser, but inside a container `localhost` is the container itself | The development Compose file lets those containers share one network address |
| Docker | Angular's inlined critical CSS needs an inline script, which a strict Content Security Policy blocks | The web Dockerfile turns that option off |
| Any managed PostgreSQL | The migration engine and the `pg` driver read `sslmode` differently. The engine checks the server's certificate only with `sslaccept=strict` | Use the connection strings in the deployment guides |
| OVHcloud PostgreSQL | Its certificate is signed by OVHcloud's own authority | Give the authority's certificate to Node, Prisma and Keycloak, as in the guide |

## Assumptions

- Expected load is a pilot: one to three companies, a few dozen people at once. Sizes in the deployment guides follow from that and are not measured on real traffic.
- The SMTP provider is still to be chosen. The guides use placeholders and port 587 with STARTTLS.
- Real accounts for Azure DevOps, Jira and GitHub have not been tried yet ([docs/try-the-project-tools.md](../../../docs/try-the-project-tools.md)).
