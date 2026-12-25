# GitHub publishing (Epic 7)

Approved documents are published to the company's GitHub repositories. This page covers the connection and each project's home (F7.1, US-701 and US-702) and publishing (F7.2, US-703 to US-706); links to code (F7.3) follow.

## The platform's GitHub App (set up once, by the platform team)

The platform talks to GitHub as one **GitHub App**. Each company installs it on its own organisation, so access is limited by GitHub itself and no company gives the platform a password or token.

Register the App (GitHub, Settings, Developer settings, GitHub Apps, New GitHub App):

- **Repository permissions, the fewest needed:** Metadata read-only (always), Contents read and write and Pull requests read and write (for publishing in F7.2, and reading pull requests for code links in F7.3), and Checks read-only (CI results of linked pull requests, F14.2, release 4 decision Q1 A). For GitHub Issues as a project tool (release 5, F20.1): **Issues read and write**.
- **Organisation permissions:** **Projects read and write**, for the project boards (F20.1). No account permissions. Adding these two to an App that companies already use changes nothing for them until an owner accepts (see *GitHub Issues as the project tool*).
- **Setup URL:** `<WEB_ORIGIN>/settings/github/installed`, with *Redirect on update* on.
- **Callback URL:** `<API_PUBLIC_URL>/api/v1/github/callback`. Leave *Request user authorization (OAuth) during installation* off: the platform asks for it itself, with its own state.
- **Where it can be installed:** any account.

API settings (keep the key and the client secret in Key Vault and give them to the API as environment values):

| Setting | Value |
| --- | --- |
| `GITHUB_APP_ID` | The App ID |
| `GITHUB_APP_SLUG` | The App's name in its address (`github.com/apps/<slug>`) |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | The App's client ID and a client secret |
| `GITHUB_APP_PRIVATE_KEY` | The App's private key (PEM; `\n` accepted for new lines) |
| `GITHUB_API_URL`, `GITHUB_WEB_URL` | `https://api.github.com` and `https://github.com` (change only for GitHub Enterprise) |
| `GITHUB_TIMEOUT_SECONDS` | Longest wait for one call (default 30) |
| `GITHUB_CODE_SCAN_SECONDS` | How often each project's repositories are searched for item codes (default 300; 0 turns it off) |
| `API_PUBLIC_URL` | Where browsers reach the API (default `http://localhost:3000`), for the callback address |

Without these, the Settings section says the App is not set up yet.

## Connecting the company (US-701)

A tenant admin opens Company settings, GitHub, and clicks **Install on GitHub**.

1. **Install.** GitHub shows the App's permissions; the admin picks the organisation and, preferably, *Only select repositories*. If they are not an owner of the organisation, GitHub sends the request to an owner and the platform says so.
2. **Confirm who you are.** GitHub sends the admin back with an installation number. GitHub warns that this number alone cannot be trusted, so the platform sends the admin to GitHub once more to confirm who they are (a signed state, valid 30 minutes, tied to this company and person).
3. **Check and save.** GitHub sends the browser to the API's callback (`GET github/callback`, not to a platform page, so GitHub's `code` and `state` never meet the platform's own sign-in). The signed state names the company, the person and the installation; the API checks the person is still a tenant admin, lists the installations that person can reach on GitHub with the code, and saves the connection only if the installation is one of them. Then it sends the browser back to Settings, with a plain message if something failed. The person's GitHub token is used for that one call and never kept. One installation serves one company only (a unique index across companies).

Then the admin **chooses the repositories the platform may use** from those the App reaches. Only those are offered to project admins; the others stay invisible to the platform. A repository still used by a project cannot be removed from the list.

- **Test:** lists the repositories the App reaches and names any chosen repository it can no longer reach.
- **Disconnect:** switches the connection off; project homes are kept for a reconnect. Removing the App from the organisation is done on GitHub (*Manage the app on GitHub*).
- No secret is stored per company: the App's key belongs to the platform, and the API gets short-lived installation tokens (one hour, kept in memory only).

Stored in `integration_connections` (kind `github`): installation number, organisation, and the chosen repositories. Audit: `integration.connected`, `integration.updated`, `integration.repositories_chosen`, `integration.tested`, `integration.disconnected`.

## A project's home (US-702)

A project admin opens the project's **GitHub repository** page (`projects/:id/github`) and picks:

- the **repository**, from those the company chose;
- the **branch**, by default the repository's default branch;
- the **folder**, by default `docs/projects/<project-key>`.

Each stage has its own subfolder:

| Stage | Folder |
| --- | --- |
| Business request | `01-business-request/` |
| Epic | `02-epics/` |
| Feature | `03-features/` |
| Functional specification | `04-functional-specs/` |
| User story | `05-user-stories/` |
| UX/UI design (release 3) | `06-ux-ui-design/` |
| Technical specification (release 3) | `07-technical-specs/` |
| Development plan (release 3) | `08-development-plans/` |
| Test strategy (release 3) | `09-test-strategy/`, with each Feature's approved test cases in `09-test-strategy/<feature code>/TEST_CASES.md` |
| Implementation record (release 4) | `10-implementation/` |
| QA validation (release 4) | `11-qa-validation/` |
| Acceptance and release (release 4) | `12-releases/<release name>/ACCEPTANCE_AND_RELEASE.md` and `RELEASE_NOTES.md` (see below) |

Folders are worked out from the project's folder when a file is written, so projects mapped before release 3 or 4 gain the new folders on their own, with no change to their mapping.

A folder is a relative path inside the repository (letters, digits, `.`, `_`, `-`; no `..`). Two projects never share a folder, or one inside the other, in the same repository. Stored as `github_project_mappings`; audit `project.github_mapped` and `project.github_unmapped`.

## Publishing approved documents (F7.2)

### How files arrive (decision Q4)

A company setting in Company settings, GitHub (`PUT tenant/github/publishing`, audit `integration.publish_method_changed`):

- **Pull request (default).** The platform writes to its own branch for the item, `delivery-platform/<item-code>`, and opens a pull request into the project's branch. A person merges it, so the repository's rules and reviews apply. While that pull request is open, a newer approved version adds a commit to it; once it is merged or closed, the next approval starts the branch again from the project's branch and opens a new pull request.
- **Direct commit.** Each approved version is committed straight to the project's branch. Branch protection that requires pull requests makes this fail with a plain reason (`GITHUB_REJECTED`).

### What is published (US-703, US-704)

- **On approval** (as for Azure DevOps, decision Q3), every stage: the approval queues a `publish_github` sync job, so publishing never slows the approval and failures are retried (F6.4).
- **One file per item**: `<folder>/<stage folder>/<item code>.md`, for example `docs/projects/mob/03-features/FE-0001.md`. A new approved version replaces the text of the same file; older versions stay in Git history.
- **The release 1 export layout** (template version, project, stage, version number, approval status with decision date and approvers, the language it was written in and the document language, then every field). The document language is the project's language, else the company's. The "exported" line shows the approval date and the product name, never the time of publishing, so the same version always gives the same file.
- **Approved versions only.** Drafts, reopened items and versions in review are never published; a reopened item keeps its last approved file until it is approved again.
- **Publishing twice changes nothing.** All files of a publish are written as one commit with the Git data API; when the result is the same tree, nothing is committed and no pull request is opened.
- **Items approved before the project had a repository**: *Publish approved items* on the project's GitHub page queues the ones whose file is missing or older (audit `project.github_publish_all`).
- Commit and pull request messages give the item code, version and title, and a link back to the item. Audit `item.published_to_github` (repository, path, method, branch, commit, pull request).

### The AI files (US-705)

Optional per project (*Also publish the AI instructions* on the project's GitHub page). From the master copy (US-504, `apps/api/prompts`):

- the coding-tool files generated from it: `.github/copilot-instructions.md` and `.github/prompts/<id>.prompt.md` at the repository root, where GitHub Copilot reads them;
- the latest version of each master prompt: `<folder>/ai-prompts/<id>.md`.

They are published when the option is turned on or the project moves, and on *Publish AI instructions now* (job `publish_prompts`, audit `project.prompts_published_to_github`). Two projects in one repository write the same `.github` files, so the second changes nothing.

### Status on the item (US-706)

The item page has a GitHub panel (`GET projects/:id/items/:itemId/github`): the published version and path with a link to the file, the pull request and its state, or the reason a publish failed with its fix steps. Project admins get **Retry** there, as on the sync status page (US-612), which now also lists GitHub jobs.

### Hand-off, prepare mode (decision Q6)

Once a project has a repository, **Prepare** in the hand-off dialog puts the hand-off package on a new branch, `agent-handoff/<item-code>-v<version>-<random>`, at `<folder>/handoff/<file>`, made from the project's branch. It opens no pull request and starts nothing; the branch is kept on the package (`agent_handoffs.target`).

## Links to code (F7.3)

### Found by the item code (US-707)

Developers put the item code in a branch name or pull request title: `feature/us-0012-sign-in`, `US-12: sign in`, `fix/FE_0007`. Case does not matter, and `-` or `_` both work; leading zeros may be left out. Every few minutes (`GITHUB_CODE_SCAN_SECONDS`), a `scan_code` sync job per project reads the latest 200 pull requests (open or not) and up to 1,000 branches of:

- the project's document repository (US-702), and
- the **code repositories** a project admin ticks on the project's GitHub page, among those the company chose (US-701).

Each code that names an item of the project links that pull request or branch to the item (`code_links`, source `auto`). The platform's own publishing branches (`delivery-platform/...`) are left out; hand-off branches (`agent-handoff/...`) are included, as agents build the code there. **Look on GitHub now** on the item or project page runs the search at once (any project member).

### Linked by hand

On the item page, developers, DevOps engineers, the item's writers and project admins may paste the address of a pull request (`https://github.com/<owner>/<repo>/pull/<n>`) or branch (`.../tree/<branch>`) in one of the company's repositories; the platform checks it exists. **Remove** works for any link; a removed link is kept as dismissed, so the next search does not bring it back (linking it by hand does). Both are in the audit log (`item.code_linked`, `item.code_unlinked`).

### State on the item and in traceability (US-708)

Each search also updates the state: pull requests **open**, **merged** or **closed**, branches **active** or **deleted**, with the time the state last changed. A linked pull request that dropped out of the latest 200 is checked on its own while it is open. The item page's **Code** panel lists them; the traceability panel shows the item's code and a chip on each item up and down the tree (`GET .../trace` returns `code` by item id).

The platform keeps only the repository, branch, number, title, address and state: no commit content and no GitHub user names.

## GitHub Issues as the project tool (Epic 20)

A company that plans its work in GitHub can have approved items as issues there, on the connection it already has. It is a project tool like Azure DevOps and Jira (`docs/project-tools.md`), with its own row in `integration_connections` (kind `github_issues`), so publishing documents never depends on it.

### Approving the permissions (US-2001)

Creating issues needs *Issues: write*, and the boards need the organisation's *Projects: write*. When the platform team adds them to the App, GitHub keeps every existing installation on the permissions it has and asks an owner of each organisation to accept the new ones.

In Company settings, GitHub Issues, a tenant admin opens the App's page on GitHub, has an owner accept, comes back and clicks **Check and turn on**. The API asks GitHub what the installation was granted (`GET /app/installations/:id`, `permissions`):

| Granted | What happens |
| --- | --- |
| Not *Issues: write* | It stays off. Publishing, code links and CI results go on as before. |
| *Issues: write* only, or a personal account | On, without boards (GitHub gives Apps no way to a personal account's boards). |
| Both | On, with boards. |
| *Issues: write* taken back later | Stays on and shows *Needs attention*; accept it again and check. |

`GET`, `POST` and `DELETE tenant/github/issues` (tenant admin). Audit: `integration.connected`, `integration.tested`, `integration.disconnected` with kind `github_issues`. Disconnecting GitHub, or changing to another organisation, turns it off too; mappings are kept.

### Repository and board (US-2002)

On the shared mapping page a project admin picks:

- the **repository** its issues go to, only from those the company allows in Company settings. It must have issues switched on and not be archived (`GITHUB_ISSUES_OFF`). While a project uses it, it cannot be taken off the company's list;
- optionally a **project board**, one of the organisation's open ones (`tool_project_mappings.board`, its number, and `board_name`). Without one everything else works;
- what each stage becomes: an **issue type** of the organisation, or a **label** where there is none (shown as "user story (label)"). Suggested by name; a User Story is never put down as a *Task* by itself.

An issue has a title, a text, a state and assignees only, so acceptance criteria, priority and business value go in the text, and there are no priorities to map.

### Sending (US-2003, US-2004)

An approved Epic, Feature or User Story becomes one issue, a sub-issue of its parent's. Tasks of an approved plan and QA defects become sub-issues of their story. (GitHub takes at most 100 sub-issues under one issue; it refuses the next, and the sync page shows it.) A new approved version updates the same issue. The rules are those of every tool (`docs/project-tools.md`); this is what is particular to GitHub:

- **Who made it.** Each issue's text ends with a link back and a hidden mark, `<!-- delivery-platform:dp-<item id> -->`. It is how the platform finds its issue again, so there is no label per item in the repository. If a person removes the mark, a link that already exists still works.
- **Never two.** When GitHub gives no clear answer while an issue is being made, the send fails with `GITHUB_ANSWER_LOST`, waits a minute, and looks for the mark (first in the 100 newest issues, then with GitHub's search) before it makes one. Other sends of the item wait too.
- **Text.** What people typed is escaped, so it looks as typed. `@name` and `#12` are broken up with an empty comment, so no GitHub user is notified and no other issue is linked. Texts over 60,000 characters are cut, with a note.
- **Labels.** People's own labels are never removed. Labels GitHub does not have yet are made on first use.
- **Dropped tasks** are closed as *not planned*, and opened again if a later plan has them back. A dropped defect gets the label `dp-removed`.
- **Asked to wait.** GitHub answers 403 both for a missing permission and for its rate limits. The client tells them apart (`GITHUB_BUSY`), and the send waits as long as GitHub asks.

### Board and reading back (US-2005, US-2006)

With a board mapped, each issue is placed on it once, where the board's own rules put new issues. If the board is closed, deleted or no longer allowed, the issue is still sent and the job's result says `skippedFields: ["board"]`.

Every read asks for up to 50 issues in one GraphQL call. The state shown is the board's *Status*, or *Open* without one; a closed issue is *Closed* and counts as finished, wherever its card is. Moving a card does not change an issue's own date, so all linked issues are read each time. An edit to the title or the text becomes a proposal for the owner, with the name of the person who made it. Email addresses are never read.

### Pull requests linked to an issue (US-2007)

The search for code (*Found by the item code*) also asks GitHub which pull requests are linked to the items' issues, by "Closes #12" or by hand in the issue's *Development* box. They appear in the item's Code panel as *Linked to its issue on GitHub*, with their CI result, whatever their branch is called. Only those in repositories the company allows are shown. A project that has issues but no repository for its documents is searched too, in the repository of its issues. A link taken off on GitHub stays in the panel until a person removes it there.

Not tried yet against a real GitHub organisation (US-2203, `docs/try-the-project-tools.md`). The GraphQL question was checked against GitHub's published schema.

## Local development

`GITHUB_API=fake` replaces GitHub with a stand-in: *Install on GitHub* comes straight back as installation `acme-bank` with three repositories (`delivery-docs`, `mobile-app`, `website`).

## CI results of linked pull requests (F14.2)

Each code search also reads the check runs of the head commit of every open or merged pull request it sees (at most 30 commits per search), and keeps one result per link: passed, failed, running, or none (the commit has no checks). A commit is read again while its checks run, or once the pull request gets a new commit. The result shows in the Code panel, on the implementation record's pull requests and on the story's trace; Submit of an implementation record warns when a listed merged pull request did not pass.

An App installed before release 4 lacks **Checks: read**. GitHub then asks the company's owner to accept the new permission; until they do, the results stay unknown and the search carries on.

## Approved releases (F16.2, US-1605 and US-1606)

When a release (stage 12, RL-0001) is approved, its publishing job writes two files in one commit, the same way as any other item (pull request or direct commit): `<folder>/12-releases/<release name>/ACCEPTANCE_AND_RELEASE.md` and `RELEASE_NOTES.md` beside it. The folder name comes from the release's Version or name field: "Mobile onboarding 1.0" becomes `mobile-onboarding-1.0`.

The same job then makes a **draft** GitHub release with the notes as its text and the folder name as its tag, aimed at the mapping's branch. A person publishes it on GitHub; the platform never publishes, edits or deletes it. Before making one it lists the repository's releases: if one already has the tag (a retry, or a stop before the platform recorded it), that one is kept, so there is never a second draft. The item's GitHub panel links to it. This uses the **Contents** permission the App already has.
