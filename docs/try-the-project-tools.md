# Trying the project tools on real test accounts (US-2203)

Everything is tested against stand-ins. This list is for one try on the real
services before a company uses them. **State: not done yet**, it needs the
accounts below. Allow about an hour per tool.

## What is needed

| Tool | Account | Platform setup |
|---|---|---|
| Azure DevOps | A free test organisation with one Agile project | None; an Entra app, or a token with *Work Items: read and write* (`docs/azure-devops.md`) |
| Jira Cloud | A free Jira Cloud site with one Scrum project | The platform's app in Atlassian's developer console: `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET`, callback address (`docs/jira.md`) |
| GitHub | A free test organisation with a private repository and a project board | The platform's GitHub App with *Issues* and organisation *Projects* read and write (`docs/github.md`) |

Use invented content only. Use a test company on the platform with one
project per tool, and one person who is company admin and project admin.

## The steps, the same for each tool

Write the date, the result and what was seen next to each step.

| # | Do | Expect |
|---|---|---|
| 1 | Connect the tool in Company settings, then press the test | "Connected". The secret is nowhere on the page |
| 2 | Choose the tool in the project and save the suggested mapping | No problem listed; real types and priorities are offered |
| 3 | Approve an Epic, a Feature under it and a story under that, with headings, a list, a link, `@someone` and `#1` in the text | Three tickets, linked parent to child, text readable, nobody notified |
| 4 | Approve a functional specification with one requirement and one use case, covered by the story | Both show in the story's ticket |
| 5 | Approve a development plan with two tasks; save a QA validation with one defect | Tasks and defect under (or linked to) the story |
| 6 | Reopen and approve the Feature with a new title | The same ticket changes; there is no second one |
| 7 | In the tool: move the story, assign someone, set sprint and estimate where the tool has them | They show on the item within 5 minutes; no email address |
| 8 | In the tool: change the Feature's title | The owner gets one proposal. *Keep the approved text* puts it back |
| 9 | Drop a task from the plan and approve it | Its ticket is marked or closed, not deleted |
| 10 | Link a ticket made by hand to a new item, then approve the item | That ticket is used |
| 11 | Delete one ticket in the tool | The item says it is missing (Jira: up to an hour later) |
| 12 | Press *Disconnect*, approve something, connect again | Nothing is sent meanwhile; it can be sent afterwards; tickets are still there |
| 13 | Export the company, search the export for the token or keys | Not found |
| 14 | Erase the test company | The receipt lists the tickets that stay, `notDone` is empty, and the secret is gone from the vault |

## Also, per tool

- **Jira:** with a required custom field on *Story*, step 2 names it. Take the app out of the approving person's connected apps in Atlassian: the admins are notified, and approving again sends what waited.
- **GitHub:** do step 2 with and without a board. Before step 1, check that publishing documents works while the new permissions are not accepted. Open a pull request with "Closes #…": it shows in the story's Code panel. Choose a public repository: the page warns.
- **Azure DevOps:** repeat steps 2 and 3 with a Scrum project.

## Results

| Tool | Date | By | Steps that failed | Fixed in |
|---|---|---|---|---|
| Azure DevOps | | | | |
| Jira Cloud | | | | |
| GitHub Issues | | | | |
