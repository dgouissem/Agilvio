# Azure DevOps sync (Epic 6)

Approved Epics, Features and User Stories go to the team's Azure DevOps board, and the board's progress comes back. What is the same for every project tool (services, addresses, audit codes, common tests) is in `docs/project-tools.md`; this page covers Azure DevOps. Its connector is `apps/api/src/integrations/azure-devops/connector.ts`.

## Connecting the organisation (US-601)

A tenant admin connects the company's organisation in Company settings, Azure DevOps (`GET/PUT/DELETE tenant/azure-devops`, `POST tenant/azure-devops/test`).

- **Address:** only Azure DevOps Services addresses are accepted, `https://dev.azure.com/{organisation}` or `https://{organisation}.visualstudio.com` (stored in the first form). The API never calls any other host for this.
- **Sign-in, recommended:** a Microsoft Entra app registration (service principal) of the company's tenant: directory (tenant) ID, application (client) ID and a client secret. The platform gets an Entra token for Azure DevOps (`499b84ac-1321-427f-aa17-267ca6975798/.default`). The company's Azure DevOps admin adds the app as a user of the organisation with Basic access and gives it the right to create and edit work items in the mapped projects. Entra ID sign-in works with Azure DevOps Services only, not Azure DevOps Server.
- **Sign-in, fallback:** a personal access token scoped to the organisation with Work Items (read and write). Microsoft is restricting tokens (global tokens stop working on 27 January 2027 and organisations can block token creation), so prefer the Entra app.
- **The secret** goes to the secret store and the database keeps only its name (`t-{tenantId}-azure-devops`): Azure Key Vault in Azure (`SECRET_STORE=keyvault`, `AZURE_KEY_VAULT_URL`, the API's managed identity needs get, set and delete on secrets). For local development only, `SECRET_STORE=local` keeps an AES-256-GCM encrypted file (`.data/secrets.json`); it is refused when `NODE_ENV=production`. The secret is never returned, logged or written to the audit log. Leaving the secret empty keeps the stored one, unless the organisation, sign-in method or app changes.
- **Test:** lists the organisation's projects and records the result on the connection (`integration.tested`). A failure is explained in plain words (sign-in refused, no access, not reachable).
- **Disconnect:** removes the secret (Key Vault soft delete) and switches the connection off. The connection row is never deleted; project mappings are kept for a reconnect.

Stored as `integration_connections` (spec v0.8 IntegrationConnection), one per company and kind; GitHub (Epic 7) uses the same table. Audit: `integration.connected`, `integration.updated`, `integration.tested`, `integration.disconnected`.

## The project's tool (US-1801 to US-1803)

Company settings list the project tools and their state (`GET tenant/project-tools`): connected, needs attention (the last test failed, the secret is missing, or sends failed on sign-in or access since the last good test) or not connected. Azure DevOps is the only one that can be connected today; Jira Cloud and GitHub Issues are listed as not available yet.

A project sends to one tool (`projects.project_tool`, `GET/PUT projects/:id/project-tool`, project admins). Saving the first Azure DevOps mapping chooses Azure DevOps. While a project uses another tool or none, nothing is sent to or read from Azure DevOps (`currentMapping` in `integrations/project-tools/tools.ts`), and a mapping can't be saved (`OTHER_TOOL_CHOSEN`).

Leaving a tool in which the project has tickets needs a confirmation (`CONFIRM_TOOL_CHANGE` with the number of tickets). Then sends that wait or failed are closed with a note, and the mapping, work items and links stay. Coming back finds them again. Audit: `project.tool_chosen`.

The tables that were only for Azure DevOps now serve every tool, with a `system` column: `tool_project_mappings`, `tool_tasks`, `tool_defects` and `tool_proposals`. Migration `20261225100000_project_tools` renames them, so all data stays (`test/project-tools-migration.spec.ts`).

## Mapping a project (US-602)

A project admin opens where the items go (`projects/:id/project-tool/mapping`), picks the Azure DevOps project and area, and checks the work item type and field of each value.

- The process is read from Azure DevOps. **Agile** and **Scrum** (and processes inherited from them) get a ready-made mapping: stories become User Stories (Agile) or Product Backlog Items (Scrum); Epics and Features keep their names.
- Any other process (CMMI, Basic, or a customised one) needs a mapping, type by type and field by field, picked from what the project offers (decision Q2).
- Every change checks the mapping live against the project: a missing type, a missing title or state field, or one field used twice has to be fixed before it can be saved; an optional field that is missing is left out of the sync with a warning.
- Stored as `tool_project_mappings`; audit `project.tool_mapped` and `project.tool_unmapped`.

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

## Sending approved items (F6.2, US-604 to US-607)

Decision Q3: an Epic, Feature or User Story goes to Azure DevOps **as soon as it is approved**, if its project is mapped and the company connected. The approval queues a background job in the same transaction (F6.4); the approval never waits for Azure DevOps.

- **Create or update.** The first approval creates a work item of the mapped type in the mapped area. A later approved version updates the same work item. The link is kept in `external_references` (spec v0.8 ExternalReference), one per item.
- **Parent links.** A Feature is linked under its Epic's work item, a story under its Feature's (`System.LinkTypes.Hierarchy-Reverse`). A parent approved but not sent yet is queued first and the child waits for it; if the platform chain changes, the parent link is moved.
- **What is sent (US-606).** Only platform-owned values (decision Q1): title; description (Epic: objective, outcome, value, scope, capabilities, assumptions; Feature: description, user value, scope, business rules; story: the "As a…" statement and description) with a link back to the item; acceptance criteria (Feature conditions as a list, story criteria as Given / when / then); priority 1 to 4 as is; Epic value score as business value; Epic start and target dates; tags. A field the work item type does not have is left out and named in the job result. State, sprint, assignee and effort are never written.
- **Tags.** Each work item carries the item code and a tag `dp-<item id>`. Tags added in Azure DevOps are kept.
- **Never twice.** If the platform stopped between Azure DevOps and its own database, the next run finds the work item by its `dp-` tag instead of creating another. A version already sent is not sent again.
- **ID and link (US-605).** The item page shows "Azure DevOps #id" linking to the work item, and whether a send is waiting or failed. The project dashboard shows the link next to items and counts items in Azure DevOps and sync failures.
- **Items approved before the mapping (US-607).** On the Sync status page, *Send items approved before the mapping* previews each approved Epic, Feature and story (create, update, up to date, already waiting), then queues only what is missing, Epics first. Audit `project.tool_backfill`; each send is audited as `item.sent_to_tool` or `item.updated_in_tool`.

## Reading back (F6.3, US-608 to US-610)

- **Board state, sprint, assignee (US-608).** Every `ADO_READ_BACK_SECONDS` (default 120, so within 5 minutes with the 30-second job runner) each mapped project with work items gets one `pull_changes` job. It reads the work items in batches of 200 and keeps state, sprint, assignee (display name only, never the email), effort and remaining work on the item's link. The item page shows them in an *Azure DevOps* panel, apart from the platform status (which is about approval); the dashboard counts items per board state. A work item deleted in Azure DevOps is flagged.
- **An edit there to approved content (US-609, decision Q1).** When a person changes a platform-owned field (title, description, acceptance criteria, priority, business value) in Azure DevOps, the read-back compares it with what was sent (ignoring markup and spacing) and opens a proposal: both values are kept, the approved version does not change, and the owner is notified (in the app and by email, kind `ado_edit`, which they can turn off). Our own sends are never taken for an edit. A further edit refreshes the same proposal. The owner either:
  - **starts a new version from it**: an approved item is reopened, title, priority and business value are copied into the draft, and text changes are shown for the owner to copy into the right fields; the draft needs approval, and its approval sends it back to Azure DevOps (audit `ticket_proposal.applied`); or
  - **keeps the approved text**: it is put back in Azure DevOps (audit `ticket_proposal.kept_approved`).
  A newer approved version sent meanwhile replaces an open proposal (status superseded, still on record).
- **Link an existing work item (US-610).** On an Epic, Feature or story that has no work item yet, a project admin enters a work item ID. It must be in the mapped Azure DevOps project, of the mapped type, and not linked to another item. If the item is approved, its approved content is then sent to that work item (Azure DevOps keeps the old text in its history); no new work item is created. Audit `item.linked_to_ticket`.

## Development plan tasks (release 3, F11.2, US-1105 to US-1107)

When a development plan (stage 8) is approved, one sync job per plan version (`push_tasks`, dedupe key `tasks:<plan>:v<n>`) sends each task (TSK-01, TSK-02…) as a work item of the mapping's task type (`tool_project_mappings.task_type`, `Task` by default when the process has it; none: tasks are not sent). Each task sits under the story's work item; a story not sent yet is sent first (`PARENT_NOT_SENT`, retried).

- The platform writes the title (`TSK-01 <task>`), the description (component, estimate, link to the plan), Original Estimate and Activity (from the task kind) when the type has those fields. Remaining Work starts at the estimate; after that Azure DevOps is in charge of it, of the state and of the assignee.
- A task is recorded in `tool_tasks` as soon as its work item exists, and carries the tag `dp-<plan id>-TSK-01`, so a retry never makes a second one.
- A task that a newer approved plan drops is moved to the `Removed` state when the task type has it, otherwise tagged `dp-removed`. It is never deleted; its row stays, marked removed, and the audit log records `task_ticket.removed`. A task that comes back in a later plan is put back on the board.
- The read-back job (F6.3) also reads each task's state, assignee name (never the email) and remaining work; the plan's page shows them.

## QA defects as Bugs (release 4, F15.2, US-1505 to US-1507)

When a QA validation (stage 11) is saved with new or changed defects, one sync job (`push_defects`, dedupe key `defects:<run>:<hash of its defects>`, run 30 seconds later so a defect being typed goes once) sends each numbered defect with a title (DEF-01, DEF-02…) as a work item of the mapping's bug type (`tool_project_mappings.bug_type`, `Bug` by default when the process has it; none: defects are not sent). The job sends what the run holds when it runs; a later job finds the Bugs up to date and calls nothing.

- The Bug sits under the work item of its case's story (from the approved test strategy); a defect with no case goes under the Feature's. One not sent yet is sent first (`PARENT_NOT_SENT`, retried).
- The platform writes the title (`DEF-01 <title>`), the repro steps (case, severity, build, environment, link to the run; the description when the type has no Repro Steps field) and Severity (critical `1 - Critical`, major `2 - High`, minor `3 - Medium`). Azure DevOps is in charge of the state and the assignee.
- A defect is recorded in `tool_defects` as soon as its Bug exists, and carries the tag `dp-<run id>-DEF-01`, so a retry never makes a second one. A defect taken out of the run gets the `dp-removed` tag; its Bug is never deleted.
- The read-back job also reads each Bug's state and assignee name (never the email). A Bug in Resolved, Closed, Done or Completed counts as fixed: the run's page says so, the "ready with an open critical or major defect" check lets it pass, and the dashboard and the trace leave it out of the open defects.

## Released items (release 4, F16.2, US-1607)

When a release is approved, each item it covers is marked "released in" it: its Features, their approved stories, and the approved designs, technical specifications, test strategies, development plans, implementation records and test runs under them. The mark shows on the item, its trace and the dashboard, and can't be changed afterwards. If the project is mapped, a `tag_release` job then adds the tag `released-<release name>` (for example `released-mobile-onboarding-1.0`) to the work items of those items that are on the board. It only adds the tag; the state of each work item stays with the team (decision Q6). Running it twice changes nothing.

## Background sync jobs (F6.4, US-611 to US-613)

Every send to Azure DevOps and every read back runs as a background job (`sync_jobs`), never inside a person's request.

- **One job per sync.** Each job has a key saying what it does (for example "send item X, version 3"). While a job with that key is waiting or running, asking again returns the same job: a double click or a repeated approval never sends twice. A unique index in the database enforces it.
- **Safe to run twice.** The handlers that sending (F6.2) and reading back (F6.3) add must give the same result when a job runs again, for example by updating the work item they created before instead of creating another.
- **Retries with back-off.** When Azure DevOps is out of reach, busy (429) or has a server error, the job waits 1, 2, 4, 8 and 16 minutes (at most an hour) and tries again, up to 6 tries.
- **Stops when a person is needed.** A refused sign-in, missing rights, a missing project, a mapping problem or a change Azure DevOps refuses (400) fails at once, with a plain explanation and fix steps; audit `sync_job.failed`.
- **A stopped worker.** A job is locked for 10 minutes while it runs; if the API stops mid-job, another run takes it over after that. Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so two API instances never run the same job.
- **Each company apart (US-613).** The runner goes company by company; each job runs in its own company's database context, with that company's connection and secret. Tests check that a job only ever sees its own company's Azure DevOps organisation and that one company can neither list nor retry another's jobs.
- `SYNC_JOB_SECONDS` (default 30) sets how often due jobs run; 0 turns the runner off.

**Status page.** Project admins open *Sync status* from the project tool page (`projects/:id/project-tool/sync`). Failures show first, each with what went wrong, how to fix it, **Retry** (audit `sync_job.retried`) and **Mark as fixed**, which asks what was done by hand (audit `sync_job.resolved`).

## Local development

`ADO_API=fake` replaces Azure DevOps with a stand-in organisation (an Agile project, a Scrum project and a customised process). Secrets starting with `bad` are refused, to see a failed test.
