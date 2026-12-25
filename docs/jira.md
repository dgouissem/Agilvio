# Jira Cloud (Epic 19)

**State:** a company can connect its Jira Cloud site (US-1901), is told when it needs a new approval (US-1902), can map a project to a Jira project (US-1903), and sends its approved items, plan tasks and QA defects there (US-1904 to US-1908). Edits made in Jira already come back through the shared read-back; F19.3 finishes that part (statuses with other names, estimates, the hourly allowance). Everything is tested against a stand-in; it has not been tried on a real Jira site.

All code is in `apps/api/src/integrations/jira/`.

| File | What it does |
| --- | --- |
| `jira.service.ts`, `jira.controller.ts` | The company's connection: approve, choose a site, test, remove; notice a lost approval |
| `connector.ts` | Jira as a project tool: projects, issue types, levels, required fields, suggested mapping |
| `session.ts` | One visit to a Jira project: sends items, tasks and defects, reads issues |
| `fake-jira-client.ts` | The stand-in (`JIRA_API=fake`) |
| `jira-client.ts` | The Jira calls: approval address, keys, sites, projects, issue types, fields; create, update, read and find issues |
| `jira-keys.ts` | Keeps and renews each company's keys (US-1902) |
| `content.ts` | Turns an approved item into a Jira title, description and labels, in English or French (US-1905) |
| `adf.ts` | Atlassian Document Format, Jira's text format, and its plain text for comparing edits (US-1910) |
| `model.ts` | Which issue type each platform item becomes, and required fields nobody would fill in (US-1903) |

## The platform's Jira app

One OAuth 2.0 (3LO) app serves the whole platform, registered in Atlassian's developer console. Each company approves it for its own site. The platform never asks for a customer's API token: Atlassian says [such apps do not meet its security requirements](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/).

| Setting | Meaning |
| --- | --- |
| `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` | The app's client ID and secret. Without them Jira is not offered |
| `JIRA_AUTH_URL`, `JIRA_API_URL` | `https://auth.atlassian.com` and `https://api.atlassian.com` |
| `JIRA_API` | `live`, or `fake` for the stand-in; the API refuses to start with `fake` in production |
| `JIRA_KEY_CHECK_HOURS` | How often each company's keys are used once (default 6; 0 is never) |
| `API_PUBLIC_URL` | The app's callback address must be `<API_PUBLIC_URL>/api/v1/jira/callback` |
| `JIRA_TIMEOUT_SECONDS` | Longest wait for one call (default 30) |

Rights asked for: `read:jira-work`, `write:jira-work` and `offline_access`. The app acts with the rights of the person who approves it, so a company should use an account made for this.

## Connecting a site (US-1901)

1. A company admin presses *Connect Jira* in Company settings. `POST tenant/jira/authorize` gives Atlassian's address, with a signed state that holds the company, the person and an end time (30 minutes).
2. The admin approves on Atlassian's page. Atlassian sends the browser to `GET jira/callback` on the API, which saves nothing and passes the answer to `/settings` as `jira_grant` and `jira_proof`. These names must not end in `code` or `state`: the web app's sign-in library removes such values from the address.
3. The page, signed in, calls `POST tenant/jira/finish`. Only the same person in the same company is accepted, so nobody can be led to connect their Jira to another company.

When the approval covers several sites, the admin chooses one (`PUT tenant/jira/site`). A new approval keeps the site already in use. While projects are mapped, the company cannot move to another site (`JIRA_SITE_IN_USE`): project numbers mean something else there.

*Test* (`POST tenant/jira/test`) signs in and counts the visible projects. *Disconnect* (`DELETE tenant/jira`) removes the keys and keeps mappings and links. Erasing a company removes its keys too.

## A new approval is needed (US-1902)

Any call that Jira answers with "approval withdrawn or expired" marks the connection once: it shows as *Needs attention*, every company admin gets a notification and an email, and the audit log has `integration.approval_needed`. The check every few hours finds it even when nothing is sent, and its use of the keys stops them from running out after 90 days.

A send that failed for this reason stays on the sync page. After the new approval (or after a site is chosen, or the company connects again) these sends are queued again by themselves, one per item version.

## Mapping a project (US-1903)

Issue types, their levels, fields, required fields and priorities are read from the Jira project. The suggestion follows decision Q1. When the project has a level above Epic, the platform's Epic uses it; the label is offered only when there is none.

Jira puts an issue only under one exactly one level up, so the types are checked for that: Epic, Feature, story, task; a defect stands on the story's level. Required fields that neither the platform nor a default value fills in stop the mapping from being saved, by name, because Jira would refuse every issue. The Jira admin makes them optional or gives them a default value. **Not possible yet:** giving such a field a fixed value on the platform.

Only the sprint and estimate fields are a choice, because they have another id on every site.

## Keys

The refresh token works once: each renewal gives the next one. The new one is written to the secret store (`t-{tenantId}-jira`) before the access token is used; access tokens stay in memory. One renewal runs at a time per company. If another copy of the API renewed first, its keys are taken. Keys that are withdrawn, or unused for 90 days, give `JIRA_APPROVAL_NEEDED`: an admin has to approve again.

## What goes to Jira

- A Feature becomes an **Epic** and a User Story a **Story** (decision Q1). The platform's Epic uses the level just above Epic when the project has one; otherwise its code is a label on the issue.
- Jira has no standard field for acceptance criteria, so they are in the description.
- Labels: `dp-<item id>` finds the issue again, then the item code and tags. An update adds labels and never removes the team's own.
- The mapping says which Jira priority each of the platform's four is, because names differ per site.
- A development plan's tasks become sub-tasks of the story (US-1906). The estimate is set when the sub-task is made; after that Jira is in charge of the remaining time. A task the approved plan no longer has gets the label `dp-removed` and is never deleted.
- A QA defect becomes a Bug (US-1907). Jira puts bugs beside stories, not under them, so the bug gets a "Relates" link to its story. A defect with no story goes under its Feature. A site with issue links switched off gets the bug without a link.

The platform keeps an issue by its key (`MOB-12`), and links to `<site>/browse/<key>`.

## Never a second issue (US-1904)

Jira's search [can lag behind](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/) by seconds, sometimes minutes. When Jira gives no clear answer while an issue is being made, the issue may exist and not be found yet. The send then fails with `JIRA_ANSWER_LOST`, waits 4 minutes and looks for the label `dp-<item id>` before it makes one. Until then no other send of that item runs, not even of a newer approved version. If Jira's search were ever more than 4 minutes behind, a second issue would still be possible.

## Limits

When Jira answers 429, the call fails with `JIRA_BUSY` and the wait Jira asked for (`retryAfterSeconds`). The client does not wait or retry itself: the sync job runs again after that time, or later. All customers share the app's [hourly allowance](https://developer.atlassian.com/cloud/jira/platform/rate-limiting), so issues are read 100 at a time.
