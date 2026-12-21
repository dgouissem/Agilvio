# A company's data: export and deletion (US-419)

A pilot agreement lets a company ask for all its data, and later ask for it
to be deleted. A platform operator does both with one script, run as the
database owner (`MIGRATION_DATABASE_URL`) with the API's storage and
Keycloak settings in the environment.

## Export

```
npm run company:export -w apps/api -- --company <slug> --out ./<slug>-export
```

The folder holds:

| Path | What it is |
|---|---|
| `manifest.json` | `format` (`delivery-platform-company-export`), `formatVersion` (now `1`), `exportedAt`, the company's `id`, `slug` and `name`, the number of rows per table, people and files |
| `tables/<table>.json` | Every row of that table for the company, as a JSON array. There is one file for every table with a `tenant_id` column, even when it is empty. Column names are the database's own (`snake_case`), ids are UUIDs, times are ISO 8601 in UTC |
| `users.json` | The people of the company: `id`, `email`, `display_name`, `preferred_language`, `created_at`. Their roles are in `tenant_memberships` and `project_memberships` |
| `files/<path>` | Every attached file, at its storage path. `tables/item_files.json` gives each file's name, item and path |

The main tables are:

- `items`: one row per business request, Epic, Feature, specification or story.
- `item_versions`: each version's form content (`data`, JSON) and status.
- `item_history`: status moves.
- `comments`, `reviews` and `notifications`.
- `project_records` and `record_links`: risks, dependencies and decisions.
- `item_links`: traceability links.
- `exports`: Markdown files made in the app.
- `audit_events`: the audit log.
- The approval rules: `approval_rule_sets`, `approval_stage_rules` and `approval_steps`.

Form field keys are listed in `apps/api/src/forms/definitions`.

The export is read inside the company's own row-level-security context, so
it can't contain another company's rows. A test checks this, and checks
that every company table is in the manifest.

## Deletion

Deletion can't be undone. Export first if the company wants a copy.

```
npm run company:erase -w apps/api -- --company <slug> --confirm <slug> --receipt ./<slug>-erasure.json
```

In one database transaction, the script:

1. Deletes every row of the company from every table with a `tenant_id` column. Tables that point to another table are emptied first. Audit events, item history and published approval rules are kept forever in normal use. They can be deleted only here: while `app.erasing_tenant` names the company, and only by the owner role. The API's roles are refused whatever they set (migration `20261221210000_company_erasure`).
2. Deletes the people who belonged to no other company. Platform operators are kept. People who are also in another company keep their account and lose only this company's memberships.
3. Deletes the company row.

Then, outside the database, it:

4. Deletes the company's Azure Blob container (`t-<company id>`). Leave this out with `--no-files`.
5. Removes the company's Entra ID sign-in from Keycloak, and deletes the Keycloak accounts of the people removed in step 2. Leave this out with `--no-sign-in`.

The receipt lists the rows deleted per table and the people deleted and
kept. It also gives `backupsExpireBy`: database backups still hold the data
until they expire. Azure Database for PostgreSQL keeps point-in-time backups
for the configured retention (7 to 35 days; pass it as
`--backup-retention-days`, default 35 to be safe). If long-term retention
through Azure Backup is ever turned on, those backups keep the data for
their own retention and must be added to the receipt. Send the receipt to the company, and keep it as the record of
the deletion. The company's own audit log is deleted with it.

Steps 4 and 5 can be run again safely if one fails.

`apps/api/test/company-data.spec.ts` tests the whole procedure on every
build. It fills two companies through the API. It then checks that:

- after the erasure, every company table has no rows left for the erased company;
- the other company's row counts are unchanged;
- a person in both companies keeps their account;
- the API's database role can't do any of it.
