# Readiness review of release 4 (US-1711)

Release 4 adds lifecycle stages 10 to 12: implementation record, QA
validation, and acceptance and release (PRs 48 to 60). This review checks
what these stages added to the platform's attack surface and data. It was done
on the code of the last release 4 PR (24 December 2026), before any pilot use.
The release 2 and 3 reviews (`docs/security-review-release2.md`,
`docs/security-review-release3.md`) still apply. The release 2 checklist
"before the pilot uses a connection" is still open.

## What release 4 added

| Addition | Where | Data it holds |
|---|---|---|
| Three new forms and their items | `items`, `item_versions` (existing tables) | Text written by people, pull request links, test results and defects, release plans |
| CI results of linked pull requests (US-1405) | `code_links.ci_state`, `ci_sha`, `ci_checked_at` | Passed, failed, running or none, and the commit it was read on |
| Defects as Azure DevOps Bugs (US-1505 to US-1507) | `ado_defects`, `ado_project_mappings.bug_type` | Defect key, title, severity, case, story, work item ID and address, what was sent, and the board's state and assignee **display name** |
| JUnit XML import (US-1503) | Nothing stored | The file is read in memory, matched to the run's cases, and returned for the person to accept |
| Go-live checklist (US-1603) | `tenant_lists` | Words chosen by the company |
| "Released in" marks (US-1607) | `item_releases` | Which approved release each item went out in, its name and date |
| Release files and draft GitHub release (US-1605, US-1606) | The company's repository | Approved texts only: `ACCEPTANCE_AND_RELEASE.md`, `RELEASE_NOTES.md`, and a **draft** release with the notes |
| Release tag on the board (US-1607) | Azure DevOps work items | The tag `released-<release name>`; states are left alone |
| AI on stages 10 to 12 (US-1707 to US-1709) | `ai_suggestions`, `ai_requests` (existing) | Drafts and the request log; the test run summary stores nothing else |

## Checks

| Check | Result |
|---|---|
| Company isolation in the database | `ado_defects` and `item_releases` have a `tenant_id` with forced row-level security and a policy (`test/rls-coverage.spec.ts` fails for any table without them). `test/release4-readiness.spec.ts` checks that each company sees only its own rows, that a row can't be written for another company, that another company's row can't be changed, and that nothing can be read without a company chosen. |
| Company isolation through the API | For an item of each new stage, another company's person gets "not found" on every read: the item, its options, trace, Azure DevOps, GitHub and AI suggestions, with Acme's project id and with their own. Starting an implementation record or a test run from another company's item, importing JUnit results into it, summarising it or drafting on it is refused and creates nothing. Another company's search and dashboard show none of these items, defects or releases. |
| GitHub permission | The App now also needs **Checks: read** (release 4 decision Q1), read-only, to read CI results. Until a company accepts it, the results stay unknown and nothing else stops (`docs/github.md`). The draft release uses the **Contents** permission the App already had. The platform never publishes, edits or deletes a release. |
| Bugs sent to Azure DevOps | Same connection, secret and least privilege as release 2. A Bug is sent only for a defect a person saved, under the story of its case or the Feature. A removed defect is tagged, never deleted. The API's database role can't delete `ado_defects` rows. Only the assignee's display name is read back, never an email (`test/qa-defects.spec.ts`). |
| JUnit XML import | At most 5 MB, as text. Only `<testcase>` elements are read: no DTD, no external entity, only the five XML entities and character references are decoded (`src/forms/junit.ts`). Nothing in the file is fetched, stored or run. |
| "Released in" marks | Written once, in the release's approval, for the release's approved items. The API's database role can't change or delete them. |
| AI on the new stages | Same switches, limits, logging and "nothing changes until a person accepts" as before. The AI reads only approved items, with the person's own rights. It never proposes test results, defect states, acceptance or go-live ticks. The test run summary keeps only the run's own case, defect and story labels, and changes nothing. |
| Audit | Defects sent as Bugs (`qa_validation.defects_sent_to_ado`), items marked released (`release.items_marked`), the release tag on the board (`release.tagged_in_ado`), the draft GitHub release (`release.github_draft_created`) and go-live checklist changes (`list.changed`) are recorded. A test keeps them in the code. |
| Company erasure | `company:erase` follows the foreign keys between company tables, so it removes `ado_defects` and `item_releases` without a list to keep up to date. The Bugs, tags, files and draft releases in the company's own Azure DevOps and GitHub stay there: they belong to the company. |

## Findings

1. **Accepted for the pilot:** release notes, defect titles and repro steps are text people write. They go to the company's own GitHub and Azure DevOps exactly as written. The help and the AI's stage notes say never to put real personal data in test data or defects; the platform doesn't scan for it. Revisit if the pilot puts real data there.
2. **Accepted for the pilot:** the JUnit reader uses simple patterns rather than a full XML parser, on purpose (no entity expansion). A report with no `<testcase>` or over 5 MB is refused with `JUNIT_INVALID`; a malformed one gives fewer matches, which the person sees before accepting.
3. **For the pilot owner:** accepting **Checks: read** on the GitHub App is a step for the company's GitHub owner. It is added to the pilot readiness pack when that pack comes back.

## Accessibility and speed

The browser check (`apps/web/e2e/a11y-perf.mjs`) now includes IM-0001, QA-0001 and RL-0001: 21 pages, with no accessibility problems. Largest Contentful Paint is 2.2 s against a 2.5 s budget. The help page guides all 12 stages in English and French.
