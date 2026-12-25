# Security review of the release 5 connections (US-2202)

Release 5 connects two more project tools, Jira Cloud (Epic 19) and GitHub
Issues (Epic 20), on a base shared with Azure DevOps (Epic 18), and writes
requirements and use cases in the tickets (Epic 21). This review was done on
the code on 25 December 2026, before any pilot use, by the same author as the
code. **Not yet done:** a test on a real Jira site and a real GitHub
organisation (US-2203, `docs/try-the-project-tools.md`), and a review by
someone else. The reviews of releases 2 to 4 still apply.

## Jira Cloud

| Check | Result |
|---|---|
| Least privilege | The platform's app asks for `read:jira-work`, `write:jira-work` and `offline_access`. Jira gives it the rights of the person who approves it, so the page asks for an account made for this. The platform calls only what sending and reading issues needs; it never deletes an issue. |
| Who approved it | The approval starts with a signed state holding the company, the person and an end time (30 minutes). Only that person, signed in to that company, can finish it (`test/release5-readiness.spec.ts`). |
| Where it can call | Only the two Atlassian addresses in the platform's own settings, never an address typed by a company. Redirects are not followed. |
| Keys | No password or token is typed. The refresh token is in the key vault, a new one at each renewal; access tokens stay in memory. The database holds only the secret's name. No answer, audit event or row holds a key (tested). |
| What comes back | Status, sprint, estimate and a person's display name, without anything from an `@` on. |
| One company slowing down others | Jira's hourly allowance is shared by all customers. Usage is counted per company, reads wait when little is left, and sends wait when Jira says so (US-1911). |

## GitHub Issues

| Check | Result |
|---|---|
| Least privilege | Two more permissions on the App already in use: Issues write, and the organisation's Projects write for boards. A company that does not accept them loses nothing (US-2001). |
| Where it writes | Only in repositories the company's admin allows, and only on issues it made or that a project admin linked. It never deletes an issue. |
| Secrets | No new one. The row has no secret (tested). |
| Text people type | Shown as typed: Markdown and HTML are escaped, and `@name` and `#12` are broken up, so an item cannot notify a stranger or link to another issue. |
| The hidden mark | It holds the item's id, which gives no access. A person who copies an issue copies its mark too; the platform goes on with the issue it already knows, and when it knows none it takes the oldest. |
| Pull requests | Only those in repositories the company allows are shown, even when GitHub names others. |

## Shared base

| Check | Result |
|---|---|
| Who may do what | Connections: company admins. Mapping, choosing a tool, sending earlier items, linking a ticket: project admins. Reading an item's ticket: members of the project. Every address was tried as a member and as another company's admin (`test/release5-readiness.spec.ts`). |
| Company isolation in the database | `tool_project_mappings`, `tool_tasks`, `tool_defects`, `tool_usage`, `external_references` and `integration_connections` have forced row-level security, tested for reading, changing and "no company chosen". |
| What can be deleted | The API's role cannot delete what was sent (`tool_tasks`, `tool_defects`, `external_references`) or the usage counts. |
| Stand-ins | The API refuses to start in production with `JIRA_API=fake` or `GITHUB_API=fake`. |
| Audit | Connecting, testing, approvals that are needed again, disconnecting, mapping, sending, reading back and every choice on a proposal are recorded. |

## Findings

1. **Issues in a public repository.** Anyone on the internet could read approved items, and nothing said so when a project chose such a repository. **Fixed:** the mapping page shows a warning, and the help says it. It is not refused, because some companies work in the open. A repository made public later is not noticed. The same is true of documents published to a public repository (release 2).
2. **Email addresses as names.** Some people have their email address as their name on GitHub; it would have been stored as the assignee. **Fixed:** only what is before the `@` is kept, as for Jira.
3. **Erasing a company could stop half-way.** When one outside step failed (a key, the GitHub App, a sign-in account), the later ones were skipped, and the script could not be run again because the company was gone. **Fixed:** every step is tried, and the receipt lists what failed under `notDone`. The Jira keys are now removed even when the connection was already disconnected.
4. **Accepted for the pilot:** Atlassian keeps showing the platform's app among the approving person's connected apps after a disconnect or an erasure. The platform deletes its keys, so it can no longer use the approval, but we found no documented way to withdraw it from here. The person removes it in their Atlassian account; the erasure receipt names the site (`jiraSites`).
5. **Accepted for the pilot:** when GitHub asks to wait, each waiting send learns it by itself, so a few more calls are made. GitHub's limits are per company, so nobody else is slowed down.
6. **Accepted for the pilot:** titles, defects and use cases go to the company's own tools as written. The platform does not look for personal data in them (as in release 4).

## Before a company uses a connection

- Jira: register the platform's app with exactly the three rights above, and keep its client secret in Key Vault.
- GitHub: add the two permissions to the App, and tell companies that an owner must accept them.
- Go through `docs/try-the-project-tools.md` on test accounts.
