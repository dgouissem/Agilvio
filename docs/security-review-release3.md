# Readiness review of release 3 (US-1311)

Release 3 adds lifecycle stages 6 to 9: UX/UI design, technical
specification, development preparation and test strategy (PRs 35 to 47). This
review checks what these stages added to the platform's attack surface and
data. It was done on the code of PR 47 (24 December 2026), before any pilot
use. The release 2 review (`docs/security-review-release2.md`) still applies
to the connections. Its checklist "before the pilot uses a connection" is
still open.

## What release 3 added

| Addition | Where | Data it holds |
|---|---|---|
| Four new forms and their items | `items`, `item_versions` (existing tables) | Text written by people, design links, task estimates, test cases |
| Design link checks (US-903) | `link_checks` | Address, whether it answered, the HTTP status or a reason, who checked and when |
| Tasks on the Azure DevOps board (US-1105 to US-1107) | `ado_tasks` | Task key and title, work item ID and address, sent version, removal, and the board's state, assignee **display name** and remaining work |
| Company lists Definition of Done and environments, branch pattern (US-1103) | `tenant_lists`, `tenant_settings.branch_pattern` | Words chosen by the company |
| Proposed test cases (US-1309) | `ai_suggestions` (kind `test_cases`) | The AI's proposal and the rows the person took |
| Test cases on GitHub (US-1207) | The company's repository | Approved test cases only, as `TEST_CASES.md` |

## Checks

| Check | Result |
|---|---|
| Company isolation in the database | `link_checks` and `ado_tasks` have a `tenant_id` with forced row-level security and a policy (`test/rls-coverage.spec.ts` fails for any table without them). `test/release3-readiness.spec.ts` checks that each company sees only its own rows. It also checks that a row can't be written for another company, that another company's row can't be changed, and that nothing can be read without a company chosen. |
| Company isolation through the API | For an item of each new stage, another company's person gets "not found" on every read: the item, its options, trace, link checks, copyable test cases, Azure DevOps, GitHub and AI suggestions. This holds with Acme's project id and with their own project id. Starting an item, checking links or asking the AI on another company's item is refused, and creates nothing (`test/release3-readiness.spec.ts`). |
| Design link checks | Only https addresses are checked. The address is looked up once, and refused if any answer is a private, loopback or link-local address. The request then goes to that same address, so a second lookup can't move it to an internal host. The check sends a HEAD request with no cookies or sign-in, gives up after 5 seconds, and never stores the page. `LINK_CHECK=fake` is refused in production. |
| Azure DevOps tasks | Same connection, secret and least privilege as release 2. A task is never deleted in Azure DevOps: it is moved to Removed or tagged. The API's database role can't delete `ado_tasks` rows. Only the assignee's display name is kept, never an email (`test/ado-tasks.spec.ts`). |
| Secrets in development plans | The form asks for the configuration and secrets *needed*, never their values. The AI's stage notes tell it never to write a value, key or password. A person can still type one: see finding 3. |
| Test data | The help text and the AI's stage notes say test data must be made up or masked, never real personal data. This is guidance, not a check: see finding 3. |
| AI on the new stages | Same switches, limits, logging and "nothing changes until a person accepts" as release 2. The AI reads only approved items of the same Feature, with the person's own rights. Proposed test cases are kept only when they name a criterion that the form offers. |
| Audit | Changing the branch pattern (`tenant.branch_pattern_changed`), the new stages added to rule sets (`approval_rules.stages_added`), tasks sent or removed (`plan.tasks_sent_to_ado`, `ado_task.removed`) and AI decisions (`ai_suggestion.decided`, with the rows taken) are recorded. A test keeps them in the code. |
| Company erasure | `company:erase` follows the foreign keys between company tables, so it removes `link_checks` and `ado_tasks` without a list to keep up to date. |

## Findings and fixes (this PR)

1. **Two item reads answered for an item that isn't in the project.** `GET .../items/:itemId/azure-devops` and `GET .../ai/suggestions` returned an empty answer ("not sent", "no suggestions") for any item id, including another company's. Row-level security meant no data leaked, but the answer differed from every other read. **Fixed:** both now answer "not found" unless the item is in the project.
2. **Two table cells had no accessible name.** These were a multiple choice cell (the stories of a design screen) and a yes/no cell (a test case's "automate"). A screen reader announced them without a label. **Fixed** in `form-field.html`. The accessibility check now covers the four new item pages and finds no problems.
3. **Accepted for the pilot:** the platform doesn't scan the text of development plans for secrets, or test strategies for personal data. The guidance is in the help, the form and the AI's notes. Revisit if the pilot puts real data there. A secret scanner on GitHub would also catch a published one.

## Accessibility and speed

The browser check (`apps/web/e2e/a11y-perf.mjs`) now includes UX-0001, TS-0001, DP-0001 and TP-0001: 18 pages, with no accessibility problems. Largest Contentful Paint is 2.2 s against a 2.5 s budget. The French header no longer runs off the screen at 1300 pixels: it wraps onto a second row.
