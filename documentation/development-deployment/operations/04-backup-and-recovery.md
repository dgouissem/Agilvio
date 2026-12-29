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

**On Azure**, a separate job does it, with its own identity. No other part of the platform can read all of this. From your computer, with the settings of the [Azure guide](../deployment/01-azure-deployment.md#2-prepare):

```bash
export JOB=dp-company-data
infra/azure/run-tool.sh npm run company:export -w apps/api -- --company <SLUG> --out /tmp/export --upload
# dp-company-data-xxxxxxx: Succeeded
```

A job's own files disappear when it ends, so `--upload` copies the export to the private container `company-exports` of the storage account. Fetch it from there. The second command gives you rights on that container only, and works after a few minutes:

```bash
ST="$(az deployment group show -g "$RG" -n platform --query properties.outputs.storageAccountName.value -o tsv)"
az role assignment create --role "Storage Blob Data Contributor" --assignee "$(az ad signed-in-user show --query id -o tsv)" \
  --scope "$(az storage account show -g "$RG" -n "$ST" --query id -o tsv)/blobServices/default/containers/company-exports" -o none
mkdir -p -m 700 export
az storage blob download-batch --account-name "$ST" -s company-exports --pattern '<SLUG>-export-*' -d export --auth-mode login
az storage blob delete-batch --account-name "$ST" -s company-exports --pattern '<SLUG>-export-*' --auth-mode login
```

What you don't delete is deleted by itself after 7 days, and can be brought back for 14 more. The export passes through the job's 4 GB of memory: for a company with more than about 2 GB of attachments, give the job more in `apps.bicep`.

For the deletion, which **can't be undone**, check the slug twice:

```bash
infra/azure/run-tool.sh npm run company:erase -w apps/api -- --company <SLUG> --confirm <SLUG> --backup-retention-days 35 --upload
unset JOB
```

The receipt is in the same container, under `<SLUG>-erasure-...`, and in the job's log. If the job says `Failed`, read the log first: the company's rows may already be gone, and the log says what is left to do by hand.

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
