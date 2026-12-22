# Azure DevOps sync (Epic 6)

Approved Epics, Features and User Stories go to the team's Azure DevOps board, and the board's progress comes back. This page covers the connection and mapping (F6.1, US-601 to US-603); sending, reading back and sync jobs follow in F6.2 to F6.4.

## Connecting the organisation (US-601)

A tenant admin connects the company's organisation in Company settings, Azure DevOps (`GET/PUT/DELETE tenant/azure-devops`, `POST tenant/azure-devops/test`).

- **Address:** only Azure DevOps Services addresses are accepted, `https://dev.azure.com/{organisation}` or `https://{organisation}.visualstudio.com` (stored in the first form). The API never calls any other host for this.
- **Sign-in, recommended:** a Microsoft Entra app registration (service principal) of the company's tenant: directory (tenant) ID, application (client) ID and a client secret. The platform gets an Entra token for Azure DevOps (`499b84ac-1321-427f-aa17-267ca6975798/.default`). The company's Azure DevOps admin adds the app as a user of the organisation with Basic access and gives it the right to create and edit work items in the mapped projects. Entra ID sign-in works with Azure DevOps Services only, not Azure DevOps Server.
- **Sign-in, fallback:** a personal access token scoped to the organisation with Work Items (read and write). Microsoft is restricting tokens (global tokens stop working on 27 January 2027 and organisations can block token creation), so prefer the Entra app.
- **The secret** goes to the secret store and the database keeps only its name (`t-{tenantId}-azure-devops`): Azure Key Vault in Azure (`SECRET_STORE=keyvault`, `AZURE_KEY_VAULT_URL`, the API's managed identity needs get, set and delete on secrets). For local development only, `SECRET_STORE=local` keeps an AES-256-GCM encrypted file (`.data/secrets.json`); it is refused when `NODE_ENV=production`. The secret is never returned, logged or written to the audit log. Leaving the secret empty keeps the stored one, unless the organisation, sign-in method or app changes.
- **Test:** lists the organisation's projects and records the result on the connection (`integration.tested`). A failure is explained in plain words (sign-in refused, no access, not reachable).
- **Disconnect:** removes the secret (Key Vault soft delete) and switches the connection off. The connection row is never deleted; project mappings are kept for a reconnect.

Stored as `integration_connections` (spec v0.8 IntegrationConnection), one per company and kind; GitHub (Epic 7) uses the same table. Audit: `integration.connected`, `integration.updated`, `integration.tested`, `integration.disconnected`.

## Mapping a project (US-602)

A project admin opens the project's Azure DevOps page (`projects/:id/azure-devops`), picks the Azure DevOps project and area, and checks the work item type and field of each value.

- The process is read from Azure DevOps. **Agile** and **Scrum** (and processes inherited from them) get a ready-made mapping: stories become User Stories (Agile) or Product Backlog Items (Scrum); Epics and Features keep their names.
- Any other process (CMMI, Basic, or a customised one) needs a mapping, type by type and field by field, picked from what the project offers (decision Q2).
- Saving checks the mapping live against the project: a missing type, a missing title or state field, or one field used twice stops it; an optional field that is missing is left out of the sync with a warning.
- Stored as `ado_project_mappings`; audit `project.ado_mapped` and `project.ado_unmapped`.

## Who is in charge of each field (US-603)

Decision Q1: the platform owns approved content; Azure DevOps owns how the work runs.

| Value | In charge | Agile / Scrum field |
|---|---|---|
| Title | Platform | System.Title |
| Description | Platform | System.Description |
| Acceptance criteria | Platform | Microsoft.VSTS.Common.AcceptanceCriteria |
| Priority | Platform | Microsoft.VSTS.Common.Priority |
| Business value | Platform | Microsoft.VSTS.Common.BusinessValue |
| Board state | Azure DevOps | System.State |
| Sprint | Azure DevOps | System.IterationPath |
| Assigned to | Azure DevOps | System.AssignedTo |
| Effort | Azure DevOps | Story points (Agile stories), Effort (others) |
| Remaining work | Azure DevOps | Microsoft.VSTS.Scheduling.RemainingWork (Agile stories only) |

Each side's fields are read-only in the other: the platform never writes an Azure DevOps field, and Azure DevOps values are shown in the platform without an edit box (F6.3). An edit made in Azure DevOps to a platform field becomes a proposed new version for approval (US-609); it never changes approved content directly.

## Background sync jobs (F6.4, US-611 to US-613)

Every send to Azure DevOps and every read back runs as a background job (`sync_jobs`), never inside a person's request.

- **One job per sync.** Each job has a key saying what it does (for example "send item X, version 3"). While a job with that key is waiting or running, asking again returns the same job: a double click or a repeated approval never sends twice. A unique index in the database enforces it.
- **Safe to run twice.** The handlers that sending (F6.2) and reading back (F6.3) add must give the same result when a job runs again, for example by updating the work item they created before instead of creating another.
- **Retries with back-off.** When Azure DevOps is out of reach, busy (429) or has a server error, the job waits 1, 2, 4, 8 and 16 minutes (at most an hour) and tries again, up to 6 tries.
- **Stops when a person is needed.** A refused sign-in, missing rights, a missing project, a mapping problem or a change Azure DevOps refuses (400) fails at once, with a plain explanation and fix steps; audit `sync_job.failed`.
- **A stopped worker.** A job is locked for 10 minutes while it runs; if the API stops mid-job, another run takes it over after that. Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so two API instances never run the same job.
- **Each company apart (US-613).** The runner goes company by company; each job runs in its own company's database context, with that company's connection and secret. Tests check that a job only ever sees its own company's Azure DevOps organisation and that one company can neither list nor retry another's jobs.
- `SYNC_JOB_SECONDS` (default 30) sets how often due jobs run; 0 turns the runner off.

**Status page.** Project admins open *Sync status* from the project's Azure DevOps page (`projects/:id/azure-devops/sync`). Failures show first, each with what went wrong, how to fix it, **Retry** (audit `sync_job.retried`) and **Mark as fixed**, which asks what was done by hand (audit `sync_job.resolved`).

## Local development

`ADO_API=fake` replaces Azure DevOps with a stand-in organisation (an Agile project, a Scrum project and a customised process). Secrets starting with `bad` are refused, to see a failed test.
