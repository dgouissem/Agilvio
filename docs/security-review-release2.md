# Security review of the release 2 connections (US-804)

Release 2 connects the platform to three outside services: Azure DevOps
(Epic 6), GitHub (Epic 7) and an AI provider (Epic 5). This review checks,
for each one, what the platform can reach, where the secret is kept, and
what could leak. It was done on the code of PR 34 (22 December 2026), before
any pilot use. **Not yet done:** a test against the pilot's real Azure DevOps
organisation, a registered GitHub App and the chosen AI provider. Repeat the
checklist at the end when those are set up.

## Azure DevOps

| Check | Result |
|---|---|
| Least privilege | Recommended sign-in is an Entra app (service principal) that the company's admin adds to the organisation with Basic access and work item rights in the mapped projects only. The fallback token needs Work Items (read and write) only. Nothing else is asked for (`docs/azure-devops.md`). |
| Where it can call | Only `https://dev.azure.com/{org}` or `https://{org}.visualstudio.com`, checked when the address is saved. Any other address is refused, so the API can't be pointed at an internal host. |
| Secret | Kept in Azure Key Vault. The database holds only the secret's name (`integration_connections.secret_ref`). It is never returned, logged or written to the audit log (`test/azure-devops.spec.ts`). Disconnecting deletes it, and company erasure deletes it too (US-805). |
| What goes out | Platform-owned fields of approved Epics, Features and stories only (decision Q1). |
| What comes back | Board state, sprint, effort and the assignee's display name. The assignee's email is not stored (`test/ado-read-back.spec.ts`). |

## GitHub

| Check | Result |
|---|---|
| Least privilege | A GitHub App that each company installs, preferably on selected repositories only. Repository permissions: Metadata read, Contents read and write, Pull requests read and write. No organisation or account permissions. Code links (F7.3) need no extra permission. The tenant admin narrows further, to the repositories the platform may use. |
| Proof of installation | The install is tied to the person who installed it: a signed state that expires after 30 minutes, plus a GitHub user check. One installation can serve only one company. |
| Secret | The App's private key and client secret belong to the platform, not to a company. They are kept in Key Vault and given to the API as environment values. Installation tokens are kept in memory for under an hour and never stored. |
| What goes out | Approved documents, and AI prompt files if the project turns them on. The platform writes through a pull request by default. It force-moves only its own `delivery-platform/...` branches. |
| What comes back | Branch names, pull request numbers, titles, addresses and states. No commit content and no GitHub user names. |
| Manual code links | The address must be on the configured GitHub host, over https, in one of the company's chosen repositories. The platform checks that the pull request or branch exists before saving the link. |

## AI provider

| Check | Result |
|---|---|
| Least privilege | One API key for the chosen provider (`AI_API_KEY`), given as a Key Vault reference. Companies have no key of their own. |
| What goes out | The item's text, its approved parents and the knowledge centre, read with the person's own rights (`docs/ai.md`). |
| Limits | A monthly spending cap per company (decision Q7). Each request is logged in `ai_requests`. Admins can turn AI off per company or per project. |
| What comes back | Suggestions only. A person accepts or rejects each one, and the assistant never writes to a form by itself. |
| Provider retention | Depends on the provider's terms and the account's settings. Check it for the chosen provider before the pilot (see `docs/company-data.md`). |

## Findings and fixes (this PR)

1. **Stand-ins could run in production.** `ADO_API=fake`, `GITHUB_API=fake` and `AI_PROVIDER=fake` would have silently sent nothing. `FILE_SCAN=skip` would have opened files without a malware scan. Only `SECRET_STORE=local` was refused. **Fixed:** when `NODE_ENV=production`, the API refuses to start with any stand-in, or with an `API_PUBLIC_URL` that is not https (`productionProblems` in `apps/api/src/config.ts`).
2. **The API's database role could delete records it never deletes.** This covered `sync_jobs`, `external_references`, `ado_proposals`, `code_links`, `ai_suggestions` and `agent_handoffs`. **Fixed:** migration `20261222220000_release2_readiness` revokes DELETE on them. Company erasure runs as the owner and is not affected.
3. **Read-backs from Azure DevOps were not in the audit log.** **Fixed:** `project.read_from_ado` is recorded when a read-back changes anything. It holds counts only, never content or names (US-802).
4. **Accepted for the pilot:** any project member can run **Look on GitHub now**. Each run costs a few GitHub calls per repository, against the installation's own GitHub rate limit, so the worst case is the company slowing down its own searches. Revisit if it happens.

`apps/api/test/release2-readiness.spec.ts` keeps findings 1 to 3 fixed, and checks that every integration action writes its audit event.

## Before the pilot uses a connection

- Azure DevOps: confirm the Entra app's access level and project rights with the pilot's admin, and that the process (Agile, Scrum or custom) matches the mapping (decision Q2).
- GitHub: register the App with exactly the permissions above, and keep the key and the client secret in Key Vault.
- AI: confirm the provider's data retention for the account and record it. Run the blind test with the pilot's written consent (decision Q5).
- Run `npm run company:export` on a test company, and check the export holds no secret value.
