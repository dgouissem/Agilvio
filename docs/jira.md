# Jira Cloud (Epic 19)

**State:** the parts below are built and tested against a stand-in server. Nothing in the API uses them yet, so no screen, address or company changes. Connecting a site (F19.1), sending (F19.2) and reading back (F19.3) plug them in as a connector (`docs/project-tools.md`). They have not been tried on a real Jira site.

All code is in `apps/api/src/integrations/jira/`.

| File | What it does |
| --- | --- |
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
| `JIRA_TIMEOUT_SECONDS` | Longest wait for one call (default 30) |

Rights asked for: `read:jira-work`, `write:jira-work` and `offline_access`. The app acts with the rights of the person who approves it, so a company should use an account made for this.

## Keys

The refresh token works once: each renewal gives the next one. The new one is written to the secret store (`t-{tenantId}-jira`) before the access token is used; access tokens stay in memory. One renewal runs at a time per company. If another copy of the API renewed first, its keys are taken. Keys that are withdrawn, or unused for 90 days, give `JIRA_APPROVAL_NEEDED`: an admin has to approve again.

## What goes to Jira

- A Feature becomes an **Epic** and a User Story a **Story** (decision Q1). The platform's Epic uses the level just above Epic when the project has one; otherwise its code is a label on the issue.
- Jira has no standard field for acceptance criteria, so they are in the description.
- Labels: `dp-<item id>` finds the issue again, then the item code and tags. An update adds labels and never removes the team's own.
- Priority stays 1 to 4 until the project's mapping says which Jira priority each one is, because names differ per site.

## Limits

When Jira answers 429, the call fails with `JIRA_BUSY` and the wait Jira asked for (`retryAfterSeconds`). The client does not wait or retry itself: that is for the sync jobs. All customers share the app's [hourly allowance](https://developer.atlassian.com/cloud/jira/platform/rate-limiting), so issues are read 100 at a time.

Jira's search [can lag behind](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/) by seconds, sometimes minutes. An empty `findByLabel` right after a create whose answer was lost does not prove that there is no issue. F19.2 has to wait before it creates again.
