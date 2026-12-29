# Delivery Platform (pilot)

A role-based, multi-tenant web platform that guides teams through a 12-stage
Agile delivery lifecycle, from business request to release. Code name
`delivery-platform`; the AGILIVIO brand stays out of the pilot until the
trademark checks are done.

Sources: specification v0.8, the release 1 backlog and the stage 1 to 5 field
catalogue (kept outside this repository).

## What is here

| Folder | What |
| --- | --- |
| `apps/web` | Angular 22 front end: standalone components, Signals, Angular Material, Transloco (22 languages, see `docs/languages.md`) |
| `apps/api` | NestJS 12 modular monolith, REST under `/api/v1`, Prisma 7 on PostgreSQL 16 |
| `apps/api/prisma` | Data model and migrations, including the hand-written row-level security migration |
| `infra` | Local PostgreSQL and Keycloak (Docker Compose), Keycloak realm with test users |
| `apps/api/prompts` | Versioned master copy of every AI prompt (release 2) |
| `docs/adr` | Architecture decision records |

## Release 1 progress

| Feature | Stories | State |
| --- | --- | --- |
| F1.1 Tenants and isolation | US-101 set-up script, US-102 row-level security, US-103 cross-company tests, US-104 company switch | Done |
| F1.2 Sign-in and accounts | US-105 Keycloak sign-in, US-106 invitations and deactivation, US-107 Microsoft Entra ID sign-in | Done |
| F1.3 Projects, roles and rights | US-108 projects, US-109 roles, US-110 permission check, US-111 support access | Done |
| F1.4 Audit and languages | US-112 audit log, US-113 English/French with saved preference, US-114 company name, logo, default language | Done |
| F2.1 Stage and form definitions | US-201 versioned form definitions, US-202 all field types, US-203 labels in both languages, US-204 company lists | Done; business request is the first form |
| F2.2 Drafts and autosave | US-205 autosave, US-206 colleague conflict, US-207 title-only drafts, US-208 attachments | Done |
| F2.3 Checks on Submit | US-209 errors block and warnings do not, each pointing to its field; US-210 checks declared per form as data | Done; Submit runs them (F2.4) and a **Check** button runs them on demand |
| F2.4 Statuses, versions and Reopen | US-211 seven statuses with allowed moves only, each in history and the audit log; US-212 Blocked with a reason; US-213 Reopen as a new draft version, the old one Superseded once the new one is approved; US-214 compare two versions | Done; Approve, Request changes and Reject arrive with reviews (Epic 3) |
| F2.5 Comments | US-215 comments on a whole item or one field, with replies, resolve and reopen; US-216 @mentions notify colleagues in the app (Notifications menu) | Done; emailed since F3.4 |
| F3.1 Approval-rules engine | US-301 rule sets with versions and steps per company; US-302 default template at set-up; US-303 nobody approves their own work; US-304 every stage keeps an approver (database-enforced); US-305 Submit blocked with who to ask | Done |
| F3.2 Approval-rules editor | US-306 overview in plain sentences, Default or Customised; US-307 edit, add, remove and reorder steps; US-308 Try it on a project and author; US-309 publish with a note, history of versions; US-310 reset a stage to the default | Done |
| F3.3 Reviews | US-311 approve, request changes or reject with a reason (required as the company's rules say); US-312 parallel and sequential steps asked in turn; US-313 owner invites reviewers who comment but never approve; US-314 due date in working days, one in-app reminder after it, "Waiting for my review" list. The database refuses a request to the item's author | Done |
| F3.4 Notifications | US-315 every notification (review requests, reminders, invitations, decisions, mentions) is also emailed once, in the reader's language, through standard SMTP; US-316 each person chooses which emails they get, per company; in-app notifications are always on | Done |
| F4.1 Stage 2-5 forms | US-402 Epic, US-403 Feature (capability chosen from the approved parent Epic), US-404 functional specification (requirements and rules numbered FR-01, RULE-01, never renumbered), US-405 user story (requirements, actors and rules from the approved specifications of its Feature; "As a… I want… so that…" shown as you type); US-406 start an Epic from a request, a Feature from an Epic, a specification or story from a Feature, with the link filled in; US-407 risks, dependencies and decisions as shared project records (RISK-0001, DEP-0001, DEC-0001), linked to the items they affect and shown on their child items too; closed, never deleted | Done |
| F4.2 Dashboard and my work | US-408 project dashboard: totals, blocked items with reasons, overdue reviews, recent changes; US-409 the 12-stage navigator (stages 6-12 shown as later; "filled in" counted apart from "approved"); US-410 My work page: drafts, items sent back, reviews and mentions, soonest due first; US-411 search by words, project, type, status, owner, tag and Blocked, filtered and paged on the server, only in my projects | Done |
| F4.3 Traceability | US-412 from any item, where it came from and what came of it (request → Epic → Feature → specification and story, both ways); US-413 specification requirements no story covers, shown on the specification and its Feature; US-414 other links between items (relates to, depends on, duplicates, replaces), many-to-many, read from both ends | Done |
| F4.4 Markdown export | US-415 export an item or a whole stage as Markdown, stating project, item, version, languages, date and approval status (optionally approved versions only); US-416 export language: the person's pick, then the project's, theirs, the company's, English (project admins set the project language); US-417 versioned export templates with their own copy of the form words, template version and file kept with each export and downloadable again unchanged (`npm run export:template -w apps/api` adds a version when the app's words change) | Done |
| F4.5 Knowledge centre and pilot readiness | US-418 help next to every field and an example for every typed field, a guide per stage on the item page, and a Help page (stages, statuses, roles, questions), in English and French; US-419 company data export in a documented format and a tested erasure procedure (`npm run company:export` / `company:erase`, see `docs/company-data.md`); US-420 WCAG 2.2 AA scans (components and signed-in pages), page-load and API response-time budgets, licence scan, SBOM and vulnerability scan in CI (see `docs/quality-checks.md`) | Done |

## Release 2 progress

| Feature | Stories | State |
| --- | --- | --- |
| F5.1 AI provider choice and set-up | US-501 blind-test kit: anonymised items sent to each candidate, drafts scored without knowing the provider, results with cost per draft and EU data terms (`npm run ai:blind-test -w apps/api`; 20 items written for the test until the pilot's consent arrives); US-502 provider adapter with Azure OpenAI, Mistral and Anthropic behind it, chosen by `AI_PROVIDER`; US-503 AI off by default, switched on per company after reading the data terms, and off per project, both audited; US-504 versioned prompts in `apps/api/prompts`, prompt version on every AI request, coding-tool files generated from them. See `docs/ai.md` | Done; provider choice waits for the blind test (ADR 0004) |
| F5.5 Safety, logging and cost | US-516 AI sees only what the requesting person may see (company, project and stage checked; approved sources only when asked); US-517 every AI request logged and a monthly report by person, project and purpose (`/ai-usage`); US-518 the AI service's tokens are refused on every endpoint, and the AI code can't write items or decisions; US-519 monthly limit per company, EUR 50 to start, warning at 80 %, paused at 100 % | Done |
| F5.2 Drafting help | US-505 ask what a stage or field needs, answered from the knowledge centre text in the person's language; US-506 first draft of the empty text fields (or one field) from the approved parents, on all five forms; US-507 improve a text: clearer, shorter or more precise; US-508 suggestion panel marked as AI with sources and side-by-side compare: accept all or part, edit, reject or ask again, every choice audited, the person's own autosave applies it; US-509 company writing style and glossary in Settings. See `docs/ai.md` | Done |
| F5.3 Quality checks | US-510 AI finds missing, vague, contradictory or duplicate requirements and glossary misuse, each pointing to its field, dismissable with a reason; US-511 suggested Given/When/Then criteria, dependencies and open questions, added only when accepted; US-512 comparison with the approved parent (not covered / not in parent); US-513 summary of open review comments linked to each comment; US-514 check results explained in plain words next to each one. See `docs/ai.md` | Done |
| F5.4 Translation | US-515 French/English translation of an item as a suggestion: glossary terms with no approved translation flagged for a person, taken whole, saved into the draft or as a new draft version of an approved item. See `docs/ai.md` | Done |
| F5.6 Agent hand-off | US-520 Markdown hand-off package of an approved item (brief, context, requirements, data items, acceptance criteria, open questions), kept and logged as AgentHandoff; US-521 export and prepare modes as separate rights per role, set by the tenant admin (prepare waits for the GitHub connection). See `docs/agent-handoff.md` | Done |
| F6.1 Azure DevOps connection and mapping | US-601 company connection (Entra app or token, secret in Key Vault, connection test); US-602 project mapping for Agile, Scrum and customised processes; US-603 field-ownership table. See `docs/azure-devops.md` | Done |
| F6.2 Sending approved items to Azure DevOps | US-604 sent on approval, updated on each new approved version, parent links follow the chain; US-605 work item ID and link on items and dashboard; US-606 priority, business value, dates, tags and acceptance criteria; US-607 send already-approved items with a preview, no duplicates. See `docs/azure-devops.md` | Done |
| F6.3 Reading back from Azure DevOps | US-608 board state, sprint, assignee and effort read back every 2 minutes, shown apart from the platform status; US-609 an Azure DevOps edit to approved content becomes a proposal for the owner (new version or keep approved text); US-610 link an existing work item by ID. See `docs/azure-devops.md` | Done |
| F6.4 Sync reliability and monitoring | US-611 background sync jobs, safe to retry, with back-off; US-612 sync status page with plain failures, fix steps, retry and manual fix (audited); US-613 cross-company tests for connections and sync jobs. See `docs/azure-devops.md` | Done |
| F7.1 GitHub connection | US-701 the company installs the platform's GitHub App (fewest permissions, installation checked against the person who installed it) and chooses the repositories the platform may use; US-702 each project gets a repository, branch and folder (`docs/projects/<key>/` with a subfolder per stage). See `docs/github.md` | Done |
| F7.2 Publishing documents | US-703 each approved version published as Markdown in the release 1 export layout, through a pull request by default or by direct commit (company setting); US-704 approved versions only, one file per item, history kept in Git, publishing twice changes nothing; US-705 AI master prompts and Copilot files, optional per project; US-706 publish status, links and retry on the item. Hand-off prepare puts the package on a new branch. See `docs/github.md` | Done |
| F7.3 Links to code | US-707 branches and pull requests whose name or title holds an item code (US-0012) link to the item automatically, from the project's document and code repositories, every few minutes or on request; a link can also be added by its address or removed; US-708 open, merged or closed shown on the item's Code panel and in traceability. See `docs/github.md` | Done |
| F8.1 Release 2 readiness | US-801 the dashboard shows the Azure DevOps project, the GitHub repository, published documents, linked code and sync health; US-802 every connection change and push is audited (read-backs too); US-803 help for the AI assistant, Azure DevOps and GitHub in English and French, and a test that fails on a missing text; US-804 security review of the new connections (`docs/security-review-release2.md`): stand-ins refused in production, fewer database rights; US-805 company export and erasure cover AI logs, sync records and connections, delete integration secrets and the GitHub installation, and report what stays in the company's own tools (`docs/company-data.md`) | Done |

## Release 3 progress

Backlog: stages 6 to 9 of the lifecycle (UX/UI design, technical specification, development preparation, test strategy and cases); stages 10 to 12 follow in release 4.

| Feature | Stories | State |
| --- | --- | --- |
| F13.1 Approvals and roles for the new stages | US-1301 stages 6 to 9 exist with their usual writers (UX/UI Designer; Solution Architect or Tech Lead; Tech Lead; QA Engineer) and default approvers (Product Owner; Solution Architect, or a Tech Lead when the architect wrote it; Solution Architect or another Tech Lead; Product Owner and Tech Lead); US-1302 a company whose rules were published before release 3 keeps them unchanged, sees the new stages marked New, and its next draft gets the default rules for them; Submit in a stage with no rules explains why. Nothing can be created in a new stage until its form is built | Done |
| F9.1 UX/UI design form | US-901 a UX/UI Designer starts a design from an approved Feature (code UX-0001), with autosave; US-902 screens numbered SCR-01, SCR-02… each showing some of the Feature's approved stories; US-903 design links to any tool, https only, with a "Check link" that asks the public address once and keeps only whether it answered; US-904 Submit checks: every story covered has a screen, no screen shows a story not covered, links are https, a link that did not answer is a warning. Export template 2 adds the form's words | Done |
| F9.2 Design on the trace | US-905 a user story's traceability shows the designs that cover it, the screens that show it (SCR-xx) and their design files; US-906 a Feature's traceability and the project dashboard list the approved stories that no approved design covers yet | Done |
| F10.1 Technical specification form | US-1001 a Solution Architect or Tech Lead starts a technical specification (TS-0001) from a Feature once the Feature and its functional specification are approved; US-1002 components numbered CMP-01 pick the requirements (FR-xx) they cover from the approved functional specification only; US-1003 decisions numbered DEC-01, risks with a fixed impact list; US-1004 Submit checks: every requirement has a component, no component names a requirement the specification lost, a high-impact risk needs a mitigation (errors); a security section under 20 words and an interface without an owner (warnings). Export template 3 adds the form's words | Done |
| F10.2 Requirement coverage | US-1005 a functional specification's traceability shows, for each requirement, the components of technical specifications that cover it; US-1006 when a new approved version of a functional specification adds a requirement that a technical specification does not cover, its owner and the specification's owner are notified (in the app and by email), and the technical specification's traceability flags the requirements it leaves out | Done |
| F11.1 Development plan form | US-1101 a Tech Lead starts a development plan (DP-0001) from a user story once the story and its Feature's technical specification are approved; the branch name is suggested from the story code; US-1102 tasks numbered TSK-01 with a kind, a component picked from the approved technical specification and an estimate in hours, with the total shown; US-1103 tenant admins keep the Definition of Done and environments lists and the branch name pattern ("{code}" for the story code, "*" for lowercase words) in Settings, audited; US-1104 Submit checks: a task without an estimate or over 40 hours, an unticked Done item without a reason (errors); a component with no task, a branch name off the pattern (warnings). Export template 4 adds the form's words | Done |
| F11.2 Tasks on the Azure DevOps board | US-1105 when a development plan is approved, one sync job per plan version sends each task as an Azure DevOps Task under the story's work item (the story is sent first if needed), never twice, even after a stop; the mapping page gains the task work item type; US-1106 each task's state, assignee name and remaining work come back with the read-back and show on the plan; US-1107 a task a newer approved plan drops is moved to Removed, or tagged `dp-removed` when the process has no such state, never deleted, and audited; US-1108 a user story's hand-off package (layout version 2) includes its approved development plans | Done |
| F12.1 Test strategy and cases | US-1201 a QA Engineer starts a test strategy (TP) from an approved Feature, with autosave; US-1202 test cases are numbered TC-01 and never renumbered, each picks a story and an acceptance criterion offered from approved stories only (criteria named by position, such as `US-0001/AC-2`); US-1203 Submit is stopped while an acceptance criterion has no case or a case has no steps or expected result, and warns when negative cases cover fewer than half the stories or a performance target of the technical specification has no non-functional test; US-1204 cases can be copied from another Feature's strategy of the same project, as new rows without number, story or criterion | Done |
| F12.2 Test coverage | US-1205 a user story's trace shows, per acceptance criterion of its approved version, the test cases of live strategies that check it, and flags criteria with none; US-1206 when an approved story version rewords or drops a criterion that has test cases, the strategy's owner gets a criterion_changed notification and those cases show "to review" on the story and the strategy until the strategy is approved again; US-1207 an approved test strategy publishes its Feature's `09-test-strategy/<feature code>/TEST_CASES.md` to GitHub with the release 2 publishing | Done |
| F13.2 Dashboard and trace | US-1303 the dashboard navigator, blockers, search and the project's New item menu count stages 6 to 9 like the first five; US-1304 the trace shows how many screens, components, tasks or test cases each new-stage item holds, from the business request down and back up, and a Feature's trace and the dashboard flag acceptance criteria of approved stories no test case checks and approved requirements no component covers | Done |
| F13.3 Export and GitHub | US-1305 items and whole stages of stages 6 to 9 export as Markdown with the release 1 header in the project language; export template 6 prints the Definition of Done and environment lists by name; US-1306 approved items of stages 6 to 9 publish to `06-ux-ui-design/`, `07-technical-specs/`, `08-development-plans/` and `09-test-strategy/` (with the Feature's TEST_CASES.md in the same commit); existing project homes gain the folders on their own | Done |
| F13.4 AI help on the new forms | US-1307 drafting, completion and quality review of stages 6 to 9 use new prompt versions (draft-item, suggest-completion and quality-review v2) with stage notes (prompts `stage-<stage>`) and read the Feature's other approved items: stories, functional specifications and technical specifications; explain and translate work as in stages 1 to 5; US-1308 quality review findings point to the new fields and dismissals stay; US-1309 on a test strategy, the AI proposes test cases for the acceptance criteria of the Feature's approved stories (or one story); cases arrive unticked as a suggestion, only for criteria the form offers, and only the ticked ones are added | Done |
| F13.5 Help and readiness | US-1310 the help page lists the guides of all nine stages in English and French (field help, examples and guides were written with each form; the AI knowledge copy follows); US-1311 readiness review in `docs/security-review-release3.md`: cross-company tests on the new stages and on `link_checks` and `ado_tasks` (`test/release3-readiness.spec.ts`), two reads now answer "not found" for an item outside the project, the accessibility and speed check covers the four new item pages, two table cells got accessible names, and the French header wraps instead of overflowing | Done |

## Release 4 progress

Backlog: stages 10 to 12 of the lifecycle (implementation record, QA validation, acceptance and release).

| Feature | Stories | State |
| --- | --- | --- |
| F17.1 Approvals and roles for stages 10 to 12 | US-1701 stages 10 to 12 exist (codes IM, QA, RL) with their writers (Developer or Tech Lead; QA Engineer; Release Owner or Product Owner), who may also comment on their own stage, and default approvers (Tech Lead, or the Solution Architect when a Tech Lead wrote it; Product Owner, or the Sponsor; Product Owner and Sponsor, both); US-1702 a company whose rules were published earlier keeps them unchanged and sees the three stages marked New; its next draft gets the default rules for them. Nothing can be created in these stages until their forms are built, and the project page no longer offers it | Done |
| F14.1 Implementation record form | US-1401 a Developer or Tech Lead starts an implementation record (IM-0001) from an approved development plan, with autosave; it starts with the plan's branch and Definition of Done; US-1402 the pull requests linked to the story, the plan or the record by the release 2 code links are offered, and those not closed are filled in at the start; another one is added by linking it in the Code panel; US-1403 changes from the technical specification pick a component of its approved version; US-1404 Submit is stopped while no listed pull request is merged, a listed one is no longer linked, a task of the plan not Closed or Done on the board has no reason, or a Done item is unticked without a reason; a change naming no component is a warning. Export template 8 adds the form's words. The CI result warning comes with F14.2 | Done |
| F14.2 Evidence from GitHub and Azure DevOps | US-1405 the code search reads the CI result (passed, failed, running, none) of each open or merged linked pull request from GitHub checks, with the App's new read-only Checks permission, and shows it in the Code panel and the record's pull request choices; Submit warns when a listed merged pull request did not pass; US-1406 an implementation record shows its plan's tasks with the state, assignee and remaining work read back from the board; US-1407 a story's trace lists its implementation records, their status and their pull requests with state and CI | Done |
| F15.1 QA validation form | US-1501 a QA Engineer starts a QA validation (QA-0001), one test run of an approved test strategy, once a story of its Feature has an approved implementation record; it starts with a row for every case and every non-functional measure of the strategy; US-1502 each case gets passed, failed, blocked or not run with its evidence, and a failed case raises a defect (DEF-01, numbered on save) in one click; US-1503 the results of automated cases are imported from a JUnit XML report, matched by the case number (TC-03) in the test name; US-1504 Submit is stopped while a case has no result, a failed case has no defect, a non-functional measure has no result, or the recommendation is "ready" with a critical or major defect open; more than 10% not run or a missed target are warnings. Export template 9 adds the form's words | Done |
| F15.2 Defects on the Azure DevOps board | US-1505 a defect saved in a QA validation is sent as an Azure DevOps Bug under the story of its case (or the Feature), with its severity and repro steps, never twice; the mapping page gains the type defects become (Bug by default); US-1506 the run shows each Bug's state and assignee name read back from the board, and a Bug closed there counts as fixed, also for the Submit check; US-1507 the dashboard lists Features with open defects and the trace of a Feature or a story lists its open defects, by severity, critical first | Done |
| F16.1 Release form | US-1601 a Release Owner or Product Owner starts a release (RL-0001) in the project and picks Features whose latest QA validation is approved; US-1602 one acceptance row per Feature, and the accepted defects of their test runs offered as known issues, each with a workaround; the Product Owner's approval of the release records who accepted; US-1603 tenant admins keep the company's go-live checklist in Settings, like the Definition of Done (audited); environments gain Production; US-1604 Submit is stopped while a Feature is not ready, not answered or not accepted, has an open critical or major defect, a known issue has no workaround, or a go-live checklist item is neither ticked nor explained; a story without an approved implementation record, an accepted defect not listed or a date today or past are warnings. Export template 10 adds the form's words. Every stage now has its form | Done |
| F16.2 Release outputs | US-1605 an approved release publishes ACCEPTANCE_AND_RELEASE.md and RELEASE_NOTES.md to `12-releases/<release name>/` in one commit; US-1606 GitHub gets one draft release with the notes, tagged with the release name, never a second one, linked from the GitHub panel; US-1607 every item the release covers is marked "released in" it (item page, trace, dashboard), and their Azure DevOps work items get the tag `released-<release name>`, their state left to the team | Done |
| F17.2 Dashboard, trace and lifecycle end | US-1703 the dashboard counts approved Features released and in no release, next to the 12-stage navigator, and lists them; US-1704 the trace runs from the business request down to implementation records (with their pull requests), test runs (with defects) and the release, and back up (six steps); a Feature flags its approved stories with no approved implementation record, its test cases with no result in the latest test run and that no release covers it yet; a test run flags its cases without result; the dashboard lists the same | Done |
| F17.3 Export and GitHub | US-1705 implementation records, QA validations and releases export as Markdown in the project language with the release 1 header (their words came with export templates 8 to 10); US-1706 approved items of stages 10 and 11 publish to `10-implementation/` and `11-qa-validation/`, releases to `12-releases/<release name>/`; existing project homes gain the folders on their own; the GitHub page and the export dialog list all 12 stages | Done |
| F17.4 AI help on the last stages | US-1707 stage notes for implementation records, QA validations and releases, drafted from their approved plan, story, strategy and technical specification; "suggest more" adds known issues and communication rows; US-1708 "Draft the release notes" writes from the approved stories, implementation records and test runs of the release's Features, as a suggestion with its sources; US-1709 "Summarise this test run": what failed, stories at risk, what to retest, read-only | Done |
| F17.5 Help and readiness | US-1710 the help page guides all 12 stages in English and French, with field help and examples for the new forms; US-1711 cross-company tests on the new stages and the tables `ado_defects` and `item_releases` (`test/release4-readiness.spec.ts`), accessibility and speed checks on IM, QA and RL pages (21 pages, 0 problems), and `docs/security-review-release4.md` | Done |

## Release 5 progress

Backlog: a shared base for project tools, Jira Cloud, GitHub Issues, and requirements and use cases. F21.1 and the Jira building blocks do not depend on release 4, so they come first.

| Feature | Stories | State |
| --- | --- | --- |
| F21.1 Use cases in the functional specification | US-2101 use cases with a goal, an actor, steps and a result, numbered UC-01, UC-02 (form version 2; saved specifications keep version 1 until they are reopened); US-2102 a user story picks the use cases it covers from approved specifications only; US-2103 AI drafts them for a person to accept, exports print them (export template 7), and the trace lists the ones no story covers | Done |
| F18.1 Choose the tool | US-1801 Company settings list the project tools and their state; US-1802 each project sends to one connected tool, with a confirmation before it leaves one that has tickets, and the old links stay; US-1803 the Azure DevOps mappings, links, tasks, defects and proposals moved to tables for every tool, with all data kept (`docs/azure-devops.md`) | Done |
| F18.2 One way to send and read back | US-1804 one mapping page for every tool, with the problems shown before saving; US-1805 failed syncs name the tool and say how to fix them; US-1806 the owner decides on an edit made in any tool; US-1807 ticket number, link and state with the tool's name on items, dashboard and trace; US-1808 common tests every connector passes (`docs/project-tools.md`) | Done |
| F19.1 Connect and map Jira | US-1901 a company connects its Jira Cloud site by approving the platform's app, with no password or token typed; US-1902 keys renew themselves, admins are told when a new approval is needed, and waiting sends are kept; US-1903 a project is mapped with the levels and required fields its Jira project really has (`docs/jira.md`) | Done |
| F19.2 Send to Jira | US-1904 an approved Feature becomes a Jira Epic and a story a Jira Story under it, a new version updates the same issue, and a lost answer never makes a second one; US-1905 headings, lists and links look right in Jira; US-1906 plan tasks become sub-tasks, and a dropped one is marked, never deleted; US-1907 QA defects become bugs linked to their story; US-1908 items approved earlier are previewed and sent, and an existing issue can be linked to one item (`docs/jira.md`) | Done |
| F19.3 Read back from Jira | US-1909 status, sprint, assignee name and estimate come back every few minutes, and a finished status is recognised by any name; US-1910 an edit made in Jira becomes a proposal for the owner; US-1911 only changed issues are read, calls stop while Jira asks to wait, and the usage is shown per company and hour (`docs/jira.md`) | Done |
| F21.2 Requirements and use cases in the tickets | US-2104 a User Story's ticket shows the requirements and use cases it covers, with number, text and priority; US-2105 a Feature's ticket lists those of its approved specification, and both follow a new approved version. In every tool (`docs/project-tools.md`) | Done |
| F20.1 Allow and map GitHub Issues | US-2001 a tenant admin turns GitHub Issues on once an owner has approved the extra permissions on GitHub, and a company that does not keeps publishing documents as before; US-2002 a project is mapped to one of the repositories the company allows and, if used, a project board, with issue types or labels for each stage. (`docs/github.md`) | Done |
| F20.2 Send to GitHub Issues and read back | US-2003 approved Epics, Features and User Stories become issues linked as sub-issues, with the organisation's issue types or labels, and a lost answer never makes a second one; US-2004 plan tasks and QA defects appear under their story's issue; US-2005 new issues go on the project board and their status comes back, and it works without a board; US-2006 state and assignee are shown, and an edit made on GitHub waits for the owner; US-2007 pull requests linked to a story's issue show in its Code panel (`docs/github.md`) | Done |
| F22.1 Checks and help | US-2201 the help page has a guide for each project tool, in English and French, linked from the mapping page; US-2202 `docs/security-review-release5.md`, with a warning for public repositories and cross-company tests (`test/release5-readiness.spec.ts`); US-2203 the steps to try the three tools on real test accounts are in `docs/try-the-project-tools.md`, **not run yet: the accounts are missing**; US-2204 company export and deletion include the new connections, and deletion removes the Jira keys and names any step that failed (`docs/company-data.md`) | Done, except US-2203 |

## Run it locally

Step-by-step guides for Windows, Linux, Docker, Azure and OVHcloud are in
[documentation/development-deployment](documentation/development-deployment/README.md).

The proposal for AI agents and open-weight language models is in
[documentation/ai-agents](documentation/ai-agents/README.md).
In short:

Needs Node 24 (24.15 or later) and Docker.

```bash
docker compose -f infra/docker-compose.yml up -d   # PostgreSQL 16, Keycloak 26, Mailpit
npm install
cp apps/api/.env.example apps/api/.env              # local settings, with stand-ins
npm run db:migrate                                  # create tables and RLS policies
npm run db:seed-dev -w apps/api                     # two test companies
npm run start:api                                   # http://localhost:3000/api/v1
npm run start:web                                   # http://localhost:4200
```

Sign in as `alice` / `alice-dev` (Acme Bank) or `bob` / `bob-dev` (Globex
Insurance). Each sees only their own company's projects.

### Invitations (US-106)

A tenant admin invites people from the **People** page. The API asks Keycloak
(through the `delivery-platform-admin` service account) to create the account
and send the "set your password" email. Keycloak sends it through the SMTP
server set in the realm, so any mail provider works. Locally every email lands
in Mailpit: http://localhost:8025. Deactivating someone blocks that company at
once, and disables their sign-in if they have no other active company.

### Notification emails (US-315, US-316)

The API emails each notification once, in the reader's language, through any
standard SMTP server: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`,
`SMTP_PASSWORD` and `MAIL_FROM`. The provider for Azure is chosen at
deployment. Locally the emails land in Mailpit (http://localhost:8025). A
background job sends what is waiting every `EMAIL_NOTIFICATION_MINUTES`
(default 1; 0 turns email off). People choose which emails they get from the
Notifications menu, "Email settings".

### Microsoft Entra ID sign-in (US-107)

A tenant admin connects the company's Entra ID under **Company settings**:
directory (tenant) ID, application (client) ID, client secret and the
company's email domains. The API sets up a hidden Keycloak identity provider
`entra-<company slug>` from the directory's discovery document. On the
welcome screen, "Sign in with your work account" looks up the email's domain
and goes straight to that company's Microsoft sign-in. A first sign-in joins
the company as a member with no project roles.

Safety rules: an email domain belongs to one company only; public domains
(gmail.com, outlook.com, ...) are refused; and the API refuses any sign-in
through a company's provider whose email is not at one of that company's
domains (`SSO_DOMAIN_NOT_ALLOWED`). Domains are not yet proven by DNS, so the
platform operator checks them for pilot companies.

To try it locally without Azure, the realm `stand-in-entra` plays Entra:

```bash
ENTRA_DISCOVERY_URL='http://localhost:8080/realms/{directory}/.well-known/openid-configuration' npm run start:api
```

Then, as `alice`, connect directory `stand-in-entra`, application `entra-app`,
secret `dev-only-entra-secret`, domain `acme.example`. Sign out and use the
work email `lea@acme.example` (password `lea-dev`).

### Attachments (US-208)

Files up to 25 MB go to Azure Blob Storage, one container per company
(`t-<company id>`), and open only through download links valid for 5
minutes. In Azure, turn on **Microsoft Defender for Storage malware
scanning** (on upload) for the storage account: the API lets a file open
only once Defender has tagged it `No threats found`. Set
`AZURE_STORAGE_ACCOUNT_URL` and give the API's managed identity a role on
the storage account that can write blobs, read blob index tags (where the
scan result is) and create user delegation keys; *Storage Blob Data Owner*
is the built-in role to start from (check its permissions at deployment).
No key is needed.

Locally, Azurite (in docker compose) plays Azure. Nothing scans locally, so
start the API with `FILE_SCAN=skip`; without it, files stay "being checked".

### Platform operator support access (US-111)

```bash
npm run operator:set -w apps/api -- --email ops@platform.example   # after their first sign-in
```

The operator then opens read-only access to one company for at most 4 hours,
with a reason: `POST /api/v1/support/access {"tenantId", "reason", "minutes"}`.
Every page they open is written to that company's audit log.

### Create a pilot company (US-101)

```bash
npm run tenant:create -- --slug acme-bank --name "Acme Bank" \
  --admin-email admin@acme.example --admin-name "Ada Admin" --language fr
```

The admin then signs in through Keycloak with the same verified email.

## Tests

```bash
npm test                      # everything
npm test -w apps/api          # database + API isolation tests (needs PostgreSQL)
npm test -w apps/web          # front-end unit tests
```

The API tests recreate a `delivery_platform_test` database, apply every
migration and then try to cross between companies through the database and
the HTTP API. CI runs them on every pull request; to make a failure block the
merge, turn on branch protection for `main` with the CI checks required.

## Rules for new code

- Company data is read and written only inside `TenantDb.withTenant()`.
- Every new company-owned table gets `tenant_id`, composite keys with the
  tenant, and forced RLS in a hand-written migration. The coverage test fails
  otherwise.
- Every endpoint declares what it needs with `@Requires(...)` (checked by
  `PermissionGuard` through the one rule set in `src/access/permissions.ts`),
  or says why it needs nothing with `@NoPermissionNeeded(reason)`. A test
  fails when a route has neither.
- All screen text goes in `apps/web/public/i18n/en.json` and `fr.json`; a test
  fails if the two files differ in keys.
- Keys, IDs and API names are language-neutral.
- A stage form is data in `apps/api/src/forms/definitions/`, registered in
  `registry.ts`. Changing a published form means a new version, never an
  edit: saved items keep the version they were written with. Every field,
  column and choice needs a label in both languages (`forms.<stage>.fields.*`,
  `choices.*`); `test/form-labels.spec.ts` fails otherwise.
