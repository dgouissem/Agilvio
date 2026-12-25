# Project tools: one way to send and read back (F18.2)

Every project tool works the same way for the person using the platform: one mapping page, one sync page, one panel on the item. The services in `apps/api/src/integrations/project-tools/` decide what is sent and when, keep the links and compare what comes back. A **connector** only adds what is particular to its tool. Azure DevOps (`docs/azure-devops.md`), Jira Cloud (`docs/jira.md`) and GitHub Issues (`docs/github.md`; mapped in F20.1, sent with F20.2) each have one.

## What is shared and what a connector adds

| Shared, once for every tool | In the connector (`connector.ts`: `ToolConnector`, `ToolSession`) |
| --- | --- |
| When something is sent, in which order, and never twice | Create, update and find a ticket by its label |
| The links (`external_references`, `tool_tasks`, `tool_defects`) and their `system` | Read tickets: type, last change, board values, the platform's values |
| Comparing an edit with what was sent, and the owner's choice (US-1806) | Readable text of a long value, whatever its markup |
| The mapping, its checks and who is in charge of each value | What a project offers: types, fields, priorities, areas, and a suggested mapping |
| Retries, "a person is needed", the audit log | Which of its errors is which failure |

To add a tool: write the connector, add it to `TOOL_CONNECTORS` in `integrations.module.ts`, and make it pass the common tests. A tool can be chosen as soon as it has a connector; the services, the pages and the database do not change. A connector marked `mapsOnly` can be connected and mapped, but nothing is queued for it and the project tool page says that sending comes later (no connector at the moment).

**Common tests (US-1808).** `test/connector-contract.ts` runs the same 19 checks on every connector: nothing is created twice after a stop mid-job, retries only when the tool is busy or out of reach, a refused sign-in needs a person, each company keeps to itself, and so on. `connector-azure-devops.spec.ts` runs them on Azure DevOps, `connector-jira.spec.ts` on Jira, and `connector-second-tool.spec.ts` on a made-up tool with ticket keys and named priorities and without areas, so that nothing shared quietly depends on Azure DevOps.

**Waiting before a retry.** A failure can name the seconds the tool asked to wait, and can hold the item (`holdItem`): then no other send of that item runs until this one has been tried again. A tool whose search is slow to show a new ticket needs this, or a newer version would make a second ticket.

**Requirements and use cases (F21.2).** They are written in the ticket's description, not in tickets of their own (`covered.ts`, the same for every tool). A User Story shows the ones it covers: number, text and priority, and for a use case its goal, actor, steps and result. A Feature shows all those of its approved specifications, without the steps. When a new version of a specification is approved, the tickets that show a changed row are written again: the Features it covers and the stories that name the row. A row the new version dropped is shown as "no longer in the approved specification". Two limits:

- A ticket with an edit that waits for the owner is left alone; the owner's choice sends it again, with the new requirements.
- The lists take at most 12,000 characters, because Jira accepts 32,767 for a whole description. What does not fit is counted: "4 more on the platform".

A ticket sent before this existed gets the lists the next time its item or its specification is approved.

**Reading only what changed.** A tool that counts what is read can offer `changedSince`. The read-back then reads only those tickets, and all of them once an hour. `foundAs` on a ticket says that the tool gave it a new number; the link follows.

**Failure codes** keep the tool's prefix and one of six endings: `ADO_NO_ACCESS`, `JIRA_NO_ACCESS` (`_SIGN_IN_FAILED`, `_NO_ACCESS`, `_NOT_FOUND`, `_UNREACHABLE`, `_ERROR`, `_REJECTED`). The sync page says both with the text of `TOOL_NO_ACCESS` and the tool's name; a tool can have its own fix steps (`sync-codes.ts`, US-1805).

## Addresses

| Address | Who | What |
| --- | --- | --- |
| `GET/PUT/DELETE projects/:id/project-tool/mapping` | Project admin | The mapping. Without a tool of its own, the project gets the company's connected one |
| `POST projects/:id/project-tool/mapping/check` | Project admin | The problems of a mapping, before it is saved (US-1804) |
| `GET projects/:id/project-tool/projects`, `…/projects/:toolProjectId` | Project admin | The tool's projects, and what one of them offers |
| `GET/POST projects/:id/project-tool/backfill` | Project admin | Items approved before the mapping (US-607) |
| `GET projects/:id/items/:itemId/ticket` | Project member | The item's ticket: tool, number, link, state (US-1807) |
| `POST …/ticket/link`, `POST …/ticket/proposals/:proposalId` | Project admin; the item's owner | Link an existing ticket; decide on an edit made in the tool |

They replace `projects/:id/azure-devops…` and `projects/:id/items/:itemId/azure-devops…`. The web pages moved to `projects/:id/project-tool/mapping` and `/project-tool/sync`; the old page addresses lead there.

## The mapping page (US-1804)

It shows only what the tool's project really has. Every change is checked, and Save stays off while there is a problem: a missing type, title or state field, one field used twice, or a priority or area the project does not have. For a tool with levels, such as Jira, a type on the wrong level is a problem too, and so are required fields that the platform cannot fill in: the page names them.

A connector can say that a value has a fixed field (`fixedFields`), that a value is written in the description (`inDescription`), and that a stage may be a label instead of a ticket (`labelStages`). The type of such a stage is `null`, and the stage is never sent. A value saved before that is gone from the tool is shown as "not in the project" and cannot be picked again.

Priorities 1 to 4 are mapped one by one to the tool's own (`tool_project_mappings.priorities`; empty means the tool's 1 to 4 are the same). Area and process show only for a tool that has them.

## Audit

Connections use `integration.connected`, `.updated`, `.tested`, `.disconnected` and `.approval_needed`, with the tool as `kind`. Events carry the tool in their details (`tool`), and the audit page says its name: `project.tool_mapped`, `project.tool_unmapped`, `project.tool_backfill`, `project.read_from_tool`, `item.sent_to_tool`, `item.updated_in_tool`, `item.linked_to_ticket`, `ticket_proposal.opened`, `.applied` and `.kept_approved`, `task_ticket.removed`, `plan.tasks_sent_to_tool`, `qa_validation.defects_sent_to_tool`, `release.tagged_in_tool`. Events from before keep their old codes (`item.sent_to_ado`…) and their labels.

## Upgrading

Migration `20261225120000_tool_connectors` renames columns (`work_item_id` becomes `ticket_id`, now text), so deploy the API and the database together. No data is lost (`test/project-tools-migration.spec.ts`).
