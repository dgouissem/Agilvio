# Agent hand-off (F5.6, US-520 and US-521)

A hand-off package is one Markdown file made from an **approved** item, for a coding agent or a person to start from. Release 2 offers two hand-off modes (decision Q6): **export** (download the package) and **prepare** (put the package on a new branch of the project's repository). Implementing in a workspace and reviewing pull requests by agent are later work.

## The package (US-520)

`POST projects/:id/items/:itemId/handoff` with `{ mode: 'export', language?: 'en' | 'fr' }` makes the package from the item's latest approved version. Later drafts are never included. Without an approved version the answer is 409 `NO_APPROVED_VERSION`.

Its sections are fixed, in this order:

| Section | What goes in |
|---|---|
| Brief | The item's description, problem, objective, value or user story statement |
| Context | The approved parents' brief, nearest first (Feature, Epic, Business request); the item's scope, assumptions, actors and constraints; risks, dependencies and decisions linked to the item or inherited from its parents |
| Requirements | Functional requirements, business rules, exceptions, non-functional requirements; for a user story also those of the approved functional specifications of its Feature |
| Data items | Data items, from the item or its Feature's approved functional specifications |
| Acceptance criteria | Acceptance criteria, acceptance conditions and success measures |
| Open questions | Open questions of the item and of its approved parents |
| Other details | Every other filled-in field, so nothing approved is left out |
| Rules | Fixed rules for whoever starts from the package: build only the approved scope, ask instead of guessing open questions, test each criterion, no publishing, merging or deploying |

Field words come from export template 1, so a field reads the same in an export and in a package. The layout has its own version (`package_version`, now 2); a layout change is a new version. Version 2 (release 3, US-1108) adds, for a user story, a "Development plan" section after the acceptance criteria with every field of its approved development plans; packages made before keep version 1 and their file.

Each package is stored as an `agent_handoffs` row (spec v0.8 AgentHandoff) with the file, its SHA-256 and the approved versions it was made from. Rows are never changed or removed (UPDATE and DELETE revoked). The audit log records `agent_handoff.created`. `GET .../handoff` lists the person's modes and the last 20 packages; `GET .../handoff/:id` gives a package's file again, byte for byte.

## Modes as separate rights (US-521)

`tenant_settings.handoff_roles` says which project roles may use each mode. A tenant admin changes it in Company settings, Agent hand-off (`GET/PUT tenant/handoff`, audit `tenant.handoff_roles_changed`). Defaults:

- export: Tech Lead, Solution Architect, Developer, QA Engineer, Product Owner, Business Analyst
- prepare: Tech Lead

A person must be on the project and hold one of the mode's roles; otherwise 403 `HANDOFF_MODE_NOT_ALLOWED` (404 for people off the project). Neither mode publishes, merges or deploys: those stay separate rights of the GitHub publishing Features (Epic 7) and of the team's own pipeline. A person always starts any agent.

**Prepare** needs the project's GitHub repository (F7.1). It puts the package on a new branch, `agent-handoff/<item-code>-v<version>-<random>`, at `<folder>/handoff/<file>`, with no pull request (see `docs/github.md`). Without a repository, a prepare request answers 409 `GITHUB_NOT_CONNECTED`, and the screen says the mode will be available once the project has one.
