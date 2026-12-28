# Backup and recovery

What must be saved, how to get it back, and how to know that it works.

## What holds data

| What | Where | Saved by | If it is lost |
|---|---|---|---|
| `delivery_platform` database | Managed PostgreSQL | The provider, automatic | All companies' work |
| `keycloak` database | Same server | Same | Accounts and passwords; everyone must be invited again |
| Attachments | Azure Blob Storage, in both set-ups | Three zones, and 14 days for deleted files | Attached files |
| Platform secrets | Azure: Key Vault. OVHcloud: `.env` files | Vault: 90 days. Files: **your password manager** | New ones can be made |
| Companies' tool secrets | Key Vault, in both set-ups | 90 days | Companies connect their tools again |
| Code, templates, realm | Git | GitHub, and each clone | |
| Images | Registry | Can be built again from the commit | |

The two databases are on one server, so they are always restored to the same moment. That matters: people exist in both.

## Targets

Proposed for the pilot. **They are assumptions: agree on them with your customers.**

| | Azure | OVHcloud |
|---|---|---|
| Lost work at worst (RPO) | About 5 minutes | About 5 minutes; confirm it for your plan |
| Time to recover: a bad release | 10 minutes | 5 minutes |
| Time to recover: the database (RTO) | 2 hours | 3 hours |
| Time to recover: everything | 1 day | 1 day |
| Backups kept, production | 35 days | 14 days |
| Backups kept, staging | 7 days | 2 days |

## Check the backups

```bash
# Azure: the list, and the oldest moment you can go back to
az postgres flexible-server backup list -g "$RG" -s <SERVER_NAME> -o table
az postgres flexible-server show -g "$RG" -n <SERVER_NAME> --query backup
```

OVHcloud: *Control Panel > Databases > your service > Backups*. The newest must be from last night.

## Which recovery

```mermaid
flowchart TD
  A{What happened?} -->|New version is broken| B[Go back to the tag before]
  A -->|Data deleted or damaged| C{One company or all?}
  C -->|All| D[Restore the database to just before]
  C -->|One| E[Restore to a second server, copy back that part by hand]
  A -->|Attachment deleted| F[Undelete the file]
  A -->|Server or environment lost| G[Rebuild from the guide, then restore]
```

- **Go back to a version:** [Azure](../deployment/01-azure-deployment.md#11-rollback-and-recovery), [OVHcloud](../deployment/02-ovhcloud-deployment.md#15-backup-rollback-and-recovery).
- **Restore the database:** the same two sections. Both providers create a **new** server, and the old one stays. Before you start, stop the API so that nobody goes on working in the damaged data:

  | | Stop | Start |
  |---|---|---|
  | Azure | `az containerapp ingress disable -g "$RG" -n dp-api` | `release.sh` turns it on again |
  | OVHcloud | `docker compose stop api` | `docker compose up -d` |

- **After a restore**, tell people the exact time to which the data went back. Then look at:
  - emails: those not yet marked as sent at that moment are sent again;
  - tickets in Azure DevOps, Jira and GitHub created after that moment: they exist there, but the platform no longer knows them;
  - attachments added after that moment: they stay in storage without being listed.

## Undelete an attachment

Within 14 days, for both set-ups. You need *Storage Blob Data Owner* on the storage account:

```bash
az storage blob list --account-name <STORAGE_ACCOUNT> -c t-<COMPANY_ID> --include d --auth-mode login \
  --query '[?deleted].name' -o tsv
az storage blob undelete --account-name <STORAGE_ACCOUNT> -c t-<COMPANY_ID> -n '<NAME>' --auth-mode login
```

## An extra copy with pg_dump

The provider's backups disappear with the provider's account. A weekly copy elsewhere protects against that. Two things to know:

1. **`dp_owner` can't make it.** The rules that separate companies also hold for the owner, so `pg_dump` stops with `query would be affected by row-level security policy`. It needs a role with `BYPASSRLS` that may also read the tables. Look at your administrator role:

   ```sql
   SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = current_user;   -- must be t
   ```

   If it is `f`, ask the provider's documentation how to grant it. If it can't be done, rely on the provider's backups and on the export per company below.
2. **The copy holds all companies' data.** Encrypt it before it leaves the machine, and count its age when a company asks for deletion.

With such a role, from a machine that reaches the database (on OVHcloud: the server). [age](https://github.com/FiloSottile/age) encrypts to a public key; keep the private key elsewhere:

```bash
sudo apt install -y age
umask 077
pg_dump "host=<DB_HOST> port=<DB_PORT> user=<ADMIN_USER> dbname=delivery_platform sslmode=verify-full sslrootcert=<CA_FILE>" -Fc \
  | age -r <AGE_PUBLIC_KEY> > "delivery_platform-$(date +%F).dump.age"
```

Do the same for `keycloak`, then move both files to storage in another account.

**Read it back**, into an empty database that has the same roles, with the same or a newer version of the tools:

```bash
age -d -i <PRIVATE_KEY_FILE> delivery_platform-2027-01-15.dump.age | pg_restore -d "<EMPTY_DATABASE>" --exit-on-error
```

In development, as `postgres`, a dump and its restore were tested: both tenants came back.

## A company's export or deletion

What the scripts do is in [Company data](../../../docs/company-data.md). They run as the database owner, and need the API's settings for the files and accounts.

**On OVHcloud**, on the server as `deploy`:

```bash
cd /opt/delivery-platform && mkdir -p -m 700 exports
docker compose run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --env-from-file api.env -v "$PWD/exports:/exports" \
  tools npm run company:export -w apps/api -- --company <SLUG> --out /exports/<SLUG>
```

For the deletion, which **can't be undone**, replace the last line, and check the slug twice:

```bash
  tools npm run company:erase -w apps/api -- --company <SLUG> --confirm <SLUG> --receipt /exports/<SLUG>-erasure.json --backup-retention-days 14
```

Give the export to the company in an encrypted way, then delete it from the server.

**On Azure there is a gap to close before a company asks.** A job's files disappear when it ends, so `run-tool.sh` can't deliver an export. Its identity also can't read the attachments. Two ways, neither built yet:

- a small virtual machine in the virtual network, only for the time of the export, with a managed identity that may read the storage account and the owner's database address;
- better: a job with an Azure Files share, added to `jobs.bicep`.

## Practise

Each quarter, on staging. Write the date, the times and the surprises in a shared document.

- [ ] Note the time, then delete a test project
- [ ] Restore to the minute before
- [ ] Point the platform to the restored server, and sign in
- [ ] The project is back; a file opens; an invitation arrives
- [ ] Undelete one attachment
- [ ] Compare the time you needed with the target above
- [ ] Delete the extra server, and set the addresses back

**A backup that was never restored is a hope, not a backup.**

## References

- [Azure PostgreSQL: backup and restore](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-backup-restore) · [Blob soft delete](https://learn.microsoft.com/azure/storage/blobs/soft-delete-blob-overview) · [OVHcloud PostgreSQL: backups](https://docs.ovhcloud.com/en/guides/public-cloud/databases/postgresql-capabilities) · [pg_dump](https://www.postgresql.org/docs/16/app-pgdump.html)
