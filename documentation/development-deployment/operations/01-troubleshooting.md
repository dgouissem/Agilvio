# Troubleshooting

Start with the question that fits, then follow the row. Each guide also has its own table for problems of that environment only.

**Jump to:** [The first five minutes](#the-first-five-minutes) · [Start](#the-api-does-not-start) · [Sign-in](#sign-in) · [Database](#database-and-migrations) · [Attachments](#attachments) · [Email](#email) · [Project tools and AI](#project-tools-and-ai) · [Tests and builds](#tests-and-builds) · [In the cloud](#in-the-cloud) · [Ask for help](#ask-for-help)

## The first five minutes

Test from the bottom to the top. The first one that fails is where the problem is.

| # | Question | Development | Staging and production |
|---|---|---|---|
| 1 | Does the database answer? | `psql postgresql://dp_api:dp_api@localhost:5432/delivery_platform -c 'select 1'` | Azure: metric *Database is alive*. OVHcloud: `psql ...` from the server |
| 2 | Does Keycloak answer? | `curl http://localhost:8080/realms/delivery-platform/.well-known/openid-configuration` | Same path on `https://<AUTH_HOST>` |
| 3 | Does the API answer? | `curl http://localhost:3000/api/v1/health` | `https://<API_HOST>/api/v1/health` |
| 4 | Does the web app answer? | http://localhost:4200 | `https://<WEB_HOST>/healthz` |
| 5 | What does the browser say? | F12 > Console and Network | Same |

`/api/v1/health` proves only that the process runs. If it says `ok` and the pages fail, look at the database.

**Where the logs are:**

| Environment | API and web | Keycloak | PostgreSQL |
|---|---|---|---|
| Windows, native | Their terminals | Its terminal | `C:\Program Files\PostgreSQL\16\data\log` |
| Linux, native | Their terminals | Its terminal | `/var/log/postgresql/` |
| Docker | `docker compose -f <FILE> logs <SERVICE>` | Same | Same |
| Azure | `az containerapp logs show` or Log Analytics | Same | Portal > server > Logs |
| OVHcloud | `docker compose logs <SERVICE>` | Same | Control Panel > Logs |

## The API does not start

| Message | Cause | Solution |
|---|---|---|
| `Not allowed in production: ...` | `NODE_ENV=production` with a development stand-in | The message names the settings. See [production checks](../architecture/01-application-architecture.md#production-checks) |
| A list of settings with `Invalid` or `Required` | A wrong value | Compare with the [settings reference](../architecture/01-application-architecture.md#settings-reference) |
| `EADDRINUSE ... 3000` | Something else is on the port | `ss -ltnp \| grep 3000`, or in PowerShell `Get-NetTCPConnection -LocalPort 3000` |
| `Cannot find module '.../generated/prisma/...'` | The Prisma client is missing | `npm ci`, or `npx prisma generate` in `apps/api` |
| It starts, but your `.env` has no effect | The code doesn't load the file | Add `--env-file .env` to the start command |

## Sign-in

| What you see | Cause | Solution |
|---|---|---|
| *Invalid parameter: redirect_uri* | The web address is not registered for the client | Keycloak > Clients > `delivery-platform-web` > *Valid redirect URIs* and *Web origins* |
| Sign-in works, then the API says 401 | The token's issuer is not exactly `OIDC_ISSUER` | Compare with `issuer` in the answer of line 2 above: `http`/`https`, port and host must match |
| 401 for everyone after a restart | The API can't reach Keycloak's keys | From the API's machine or container, `curl` the address in `OIDC_ISSUER` |
| CORS error in the console | `WEB_ORIGIN` is not the address in the browser | Correct it, without a slash at the end |
| 403, or no company in the list | The person is in no company, or their email is not verified | Check the membership, and *Email verified* in Keycloak |
| You are signed out after a page reload | Normal: tokens are only in memory, and Keycloak signs you in again without asking | If it asks each time, look for blocked cookies |
| *Account is temporarily disabled* | Too many wrong passwords | Wait, or Keycloak > Users > the person > unlock |
| *HTTPS required* | Keycloak doesn't know it is behind HTTPS | `KC_PROXY_HEADERS=xforwarded`, and the proxy must send `X-Forwarded-Proto` |

## Database and migrations

| Message | Cause | Solution |
|---|---|---|
| `tenant context is not set` | Code read company data outside `TenantDb.withTenant()` | Correct the code. **Don't** give the role more rights |
| `permission denied for table` | A new table without a grant for `dp_app` | Add it in a migration ([rules](../../../README.md#rules-for-new-code)) |
| `query would be affected by row-level security policy` | `pg_dump` as `dp_owner`: the rules hold for the owner too | Use a role with `BYPASSRLS`: [backup guide](04-backup-and-recovery.md#an-extra-copy-with-pg_dump) |
| `P3009 migrate found failed migrations` | One stopped half-way | Below |
| `P3018` | The SQL of a migration failed | Read the PostgreSQL error under it |
| `self-signed certificate in certificate chain` | The authority of the managed database is unknown | `NODE_EXTRA_CA_CERTS`, and for migrations `SSL_CERT_FILE` |
| `password authentication failed` | Wrong password or wrong server | Print the host only, never the whole address |
| `too many connections` | More API copies than the plan allows | Fewer copies, or a larger plan |

**A failed migration.** The database remembers it, and refuses the next ones. In development, start again with an empty database. In staging or production:

1. Read the error, and look at what the migration changed before it stopped.
2. Undo those changes by hand, as `dp_owner`.
3. Say so: `npx prisma migrate resolve --rolled-back <MIGRATION_NAME>`, with the same settings as a normal migration.
4. Correct the file, and deploy again.

Never edit a migration that has already been applied somewhere: write a new one.

## Attachments

| What you see | Cause | Solution |
|---|---|---|
| "Being checked", for ever | Development: no scanner. Cloud: Defender is off or slow | Development: `FILE_SCAN=skip` in the settings that the API really reads. Cloud: storage account > Microsoft Defender for Cloud |
| Upload fails, `AuthorizationPermissionMismatch` in the log | The identity lacks *Storage Blob Data Owner*, or got it minutes ago | Wait ten minutes, then check the role |
| Upload fails, `AADSTS7000222` in the log (OVHcloud) | The Azure client secret has ended | Make a new one: [OVHcloud guide, step 7](../deployment/02-ovhcloud-deployment.md#7-attachments-and-company-secrets-on-azure) |
| 413 | The proxy's limit is under 25 MB | `client_max_body_size 26m` in Nginx |
| Download link fails | It works for 5 minutes only, or the machine's clock is wrong | Reload the page; check the clock |

## Email

| What you see | Cause | Solution |
|---|---|---|
| No invitation | Sent by **Keycloak**, from the realm's settings | Realm settings > Email > *Test connection* |
| No notifications | Sent by the **API**, from `SMTP_*` | Search the API's log for `mail`; check the person's notification settings |
| Development: nothing in Mailpit | The name `mailpit` is unknown on your machine | The hosts file: [Linux](../development/02-linux-native.md#5-keycloak), [Windows](../development/01-windows-native.md#5-keycloak) |
| Emails land in spam | The sender's domain is not proven | SPF, DKIM and DMARC records from your SMTP provider |

## Project tools and AI

| What you see | Cause | Solution |
|---|---|---|
| `SECRET_STORE_NOT_CONFIGURED` | No key vault address | `AZURE_KEY_VAULT_URL`; in development `SECRET_STORE=local` |
| GitHub or Jira comes back with an error | The callback address is not registered | `<API_PUBLIC_URL>/api/v1/github/callback`, `<API_PUBLIC_URL>/api/v1/jira/callback` |
| Items stay "waiting to be sent" | The background job is off, or the tool refuses | `SYNC_JOB_SECONDS` is not `0`; the API's log |
| No AI buttons | `AI_PROVIDER=off`, or the company has not agreed | [docs/ai.md](../../../docs/ai.md) |

More in [Azure DevOps](../../../docs/azure-devops.md), [Jira](../../../docs/jira.md) and [GitHub](../../../docs/github.md).

## Tests and builds

| What you see | Cause | Solution |
|---|---|---|
| API tests: `permission denied to create database` | Missing right | `ALTER ROLE dp_owner CREATEDB`, development only |
| API tests on Windows: `spawnSync npx ENOENT` | [Known limit](../development/01-windows-native.md#api-tests-on-windows) | WSL, Docker or the one-line change |
| API tests fail at random, one at a time not | Another run uses the same test database | Run one at a time per machine |
| `bundle initial exceeded maximum budget` | Too much code on the first page | Load the new part later; don't raise the limit without a talk |
| Page-speed check fails by a little | A busy machine | Close programs, run it again. In CI the result counts |
| `npm ci` says the lock file is out of date | `package.json` changed without it | `npm install`, and commit both |

## In the cloud

| What you see | Azure | OVHcloud |
|---|---|---|
| A new version doesn't start | `az containerapp logs show --type system`; the old version goes on | `deploy.sh` has gone back; its output shows the last lines of the log |
| It worked yesterday, and nobody deployed | Secrets changed? Quota? *Service Health* in the portal | Certificates, disk, `./check.sh`; the status page of OVHcloud |
| Slow | Metrics: database processor first, then the API | `docker stats`, then the database's metrics |
| Certificate expired | The CNAME record was removed | `sudo certbot renew`, and read its error |

Full tables: [Azure](../deployment/01-azure-deployment.md#14-problems), [OVHcloud](../deployment/02-ovhcloud-deployment.md#18-problems).

## Ask for help

Write down: the environment, the commit or image tag, the time with time zone, what you did, what you expected, what happened, and the log lines around it. **Remove** passwords, tokens, connection strings and names of people first.

## References

- [Prisma: fix failed migrations](https://www.prisma.io/docs/orm/prisma-migrate/workflows/patching-and-hotfixing) · [Prisma error codes](https://www.prisma.io/docs/orm/reference/error-reference) · [Keycloak server guides](https://www.keycloak.org/guides) · [PostgreSQL error codes](https://www.postgresql.org/docs/16/errcodes-appendix.html)
