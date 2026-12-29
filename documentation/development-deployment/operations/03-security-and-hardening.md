# Security and hardening

Rules for all environments, then the work that comes back: updates, changing secrets, incidents.

## In each environment

| Subject | Development (all four) | Staging and production on Azure | Staging and production on OVHcloud |
|---|---|---|---|
| **Secrets** | Public development values in `.env` or the Compose file. Your own keys stay out of Git | Key Vault; each identity reads its own secrets only | Files with mode 600; copy in the password manager |
| **Settings per environment** | `apps/api/.env` | Parameters of `release.sh`, GitHub environment variables | `*.env` files on the server |
| **Database connection** | `localhost`, no TLS | Private address, certificate checked | Private address, certificate checked against OVHcloud's authority |
| **Sign-in and rights** | Keycloak with test users | Keycloak without test users, brute-force protection, long passwords | Same |
| **HTTPS** | None: `localhost` only | Azure's certificates, renewed by themselves | Let's Encrypt, renewed by themselves |
| **Firewall** | Ports on `127.0.0.1` where possible | Only the three apps are public | 80 and 443 public, 22 for administrators |
| **Fewest rights** | API as `dp_api`, no `sudo npm` | One identity per container | Containers without root and added rights |
| **Vulnerable packages** | `npm audit` | CI, and an image scan | Same |
| **Logs** | Terminal | Log Analytics, 30 days | On the server, 200 MB per container |
| **Personal data** | Made-up people only | Paris; encrypted disks | Paris; attachments in Azure, Paris |
| **Backups** | None needed | 35 days in production | 14 days in production |
| **System hardening** | Automatic system updates, encrypted disk | Microsoft | [Step 5 of the guide](../deployment/02-ovhcloud-deployment.md#5-secure-the-server) |

## Rules that always hold

1. **No secret in Git**, in an image, in a ticket or in a chat. The repository is public. A secret that was pushed once is known: change it, deleting the commit is not enough. Turn on *Secret scanning* and *Push protection* in the GitHub settings.
2. **`DATABASE_URL` is always `dp_api`.** The separation between companies depends on it.
3. **The development stand-ins never go to production.** The API refuses to start with them. Don't work around that by removing `NODE_ENV=production`.
4. **No production data on another environment.**
5. **No debugger port and no database port** on the internet.
6. **Named accounts with a second factor** for Azure, OVHcloud, GitHub, DNS and Keycloak.

## Who may do what

| Person | Rights | Not |
|---|---|---|
| Developer | Write to branches; read logs on staging | Production, secrets |
| Reviewer | Approves pull requests and production deployments | Approving their own |
| Operator | Deploys, reads logs, restores | Reading companies' content without a reason |
| Platform operator (role in the app) | Read-only access to one company, at most 4 hours, with a reason, written in that company's audit log | Hidden access |
| Pipeline | Deploys to one environment | Reading secrets, giving rights |

Inside the platform, each endpoint declares the right it needs, and one rule set decides ([sign-in and rights](../architecture/01-application-architecture.md#sign-in-and-rights)).

## HTTPS and browser protection

- Only TLS 1.2 and 1.3. HTTP is redirected, and browsers remember it (HSTS, one year).
- The web image sends a strict Content Security Policy: scripts from the web app itself only, connections only to its API and Keycloak. A new outside address must be added in `infra/docker/nginx.conf.template`, with a reason.
- Test after the first deployment: [SSL Labs](https://www.ssllabs.com/ssltest/) and [Mozilla Observatory](https://developer.mozilla.org/en-US/observatory).

## Logging without leaks

- Never log passwords, tokens, connection strings, download links or the content of items.
- Who did what in the platform belongs in its **audit log**, which the API can't change or delete. Server logs are for technical problems.
- Keycloak keeps sign-in events for 90 days in the production realm. Look for many failures from one address.
- Limit who can read the logs, and keep them no longer than needed: they hold addresses and account numbers of people.

## Data protection

- Sign a data-processing agreement with each company that processes data for you: Azure, OVHcloud, the SMTP and the AI provider.
- A company can ask for its data, or for its deletion: [Company data](../../../docs/company-data.md), and [how to run it](04-backup-and-recovery.md#a-companys-export-or-deletion).
- AI help sends content to the provider you chose. It stays off until you set it up and the company agrees.

## Changing secrets

When: each year, when someone with access leaves, and at once after a leak.

| Secret | Azure | OVHcloud |
|---|---|---|
| Database role (`dp_api`, `dp_owner`, `dp_keycloak`) | New value of `dp-...-password` in the vault, `secrets.sh`, then `DB_SETUP=1 SKIP_BUILD=1 release.sh` | As avnadmin: `\password dp_api` in `psql`. New value in the `.env` file, `docker compose up -d` |
| `KEYCLOAK_ADMIN_CLIENT_SECRET` | Keycloak > Clients > `delivery-platform-admin` > Credentials > *Regenerate*; new value in the vault; restart the API | Same, then `api.env` |
| SMTP password | Vault, then restart. **Also** Keycloak > Realm settings > Email | `api.env`, and Keycloak > Realm settings > Email |
| Database administrator | `az postgres flexible-server update --admin-password`, then the vault | Control Panel > Users > *Reset password* |
| Azure client secret | None: managed identity | `az ad app credential reset`, then `api.env`. **Each year** |
| Registry token | None: managed identity | New token, `docker login ghcr.io` |
| GitHub App key, Jira secret, AI key | Make a second one there, change the vault, restart, delete the old one | Same with `api.env` |

**Azure: a new value and a restart:**

```bash
az keyvault secret set --vault-name "$VAULT" -n dp-api-password --file <(printf 'Dp1-%s' "$(openssl rand -hex 24)") -o none
infra/azure/secrets.sh                                  # rebuilds the database addresses
DB_SETUP=1 SKIP_BUILD=1 infra/azure/release.sh
# A running container keeps the old value until it restarts:
for a in dp-api dp-keycloak; do
  az containerapp revision restart -g "$RG" -n $a --revision "$(az containerapp show -g "$RG" -n $a --query properties.latestRevisionName -o tsv)"
done
```

Between the change in the database and the restart, new connections fail. Do it at a quiet hour, on staging first. Values in the realm file are read only when the realm is first imported: later changes are made in Keycloak's console.

## Regular work

| When | What |
|---|---|
| Each day (automatic) | Backups, system updates (OVHcloud), alerts |
| Each week | Read the alerts; `npm audit`; merge package updates (turn on Dependabot) |
| Each month | Build and deploy again, for updated base images; read [Keycloak's](https://www.keycloak.org/security) and [Node's](https://nodejs.org/en/blog/vulnerability) security news; remove accounts nobody uses |
| Each quarter | Practise a restore; look at who has which rights |
| Each year | Change the secrets; an outside security test; review this page |
| By April 2028 | Move from Node 24 to the next long-term version: Node 24 gets no security fixes after that |

**Keycloak updates:** change the version in `keycloak.Dockerfile` and in the Compose files, read the [upgrade guide](https://www.keycloak.org/docs/latest/upgrading/), try it on staging with a backup. The database is changed at the first start, so going back needs that backup.

## Known limits

| Limit | Risk | What helps |
|---|---|---|
| Keycloak's console is public on Azure | Password guessing | Second factor, brute-force protection; later Front Door or Application Gateway |
| The API has no general limit on calls | One user can slow it down for all | On OVHcloud, `limit_req` in Nginx; on Azure, a web application firewall. Better: in the code |
| The health check doesn't see the database | A broken database looks healthy | The database alert |
| Company domains for Entra ID are not proven by DNS | A wrong domain could be entered | The platform team checks each one by hand |
| Attachments are reachable from the internet with a link | A link that is passed on works for 5 minutes | Short life, download only |

## After an incident

1. **Stop it:** disable the account, change the secret, or close the platform (Azure: `az containerapp ingress disable`; OVHcloud: `docker compose stop`).
2. **Keep the traces:** export the logs and Keycloak's events before they expire. Don't delete servers.
3. **Understand:** since when, which companies, which data. The audit log helps.
4. **Repair,** deploy, and change every secret that could have been seen.
5. **Tell:** the affected companies without delay. If personal data is concerned, the authority within 72 hours (GDPR, article 33): bring in your data protection officer at once.
6. **Learn:** write down what happened, and add a test or an alert.

## References

- [OWASP Top 10](https://owasp.org/www-project-top-ten/) · [Keycloak: production](https://www.keycloak.org/server/configuration-production) · [Docker security](https://docs.docker.com/engine/security/) · [Azure Key Vault: good practice](https://learn.microsoft.com/azure/key-vault/general/best-practices) · [CIS benchmarks](https://www.cisecurity.org/cis-benchmarks) · [PostgreSQL row security](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)
