# GitHub publishing (Epic 7)

Approved documents are published to the company's GitHub repositories. This page covers the connection and each project's home (F7.1, US-701 and US-702); publishing (F7.2) and links to code (F7.3) follow.

## The platform's GitHub App (set up once, by the platform team)

The platform talks to GitHub as one **GitHub App**. Each company installs it on its own organisation, so access is limited by GitHub itself and no company gives the platform a password or token.

Register the App (GitHub, Settings, Developer settings, GitHub Apps, New GitHub App):

- **Repository permissions, the fewest needed:** Metadata read-only (always), Contents read and write and Pull requests read and write (for publishing in F7.2). No organisation or account permissions.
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

A folder is a relative path inside the repository (letters, digits, `.`, `_`, `-`; no `..`). Two projects never share a folder, or one inside the other, in the same repository. Stored as `github_project_mappings`; audit `project.github_mapped` and `project.github_unmapped`.

## Local development

`GITHUB_API=fake` replaces GitHub with a stand-in: *Install on GitHub* comes straight back as installation `acme-bank` with three repositories (`delivery-docs`, `mobile-app`, `website`).
