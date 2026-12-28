# Testing and quality

What is tested, how to run it, and what must be green before a release.

## Overview

| Kind | What it proves | Command | Needs | Time here |
|---|---|---|---|---|
| Web unit tests | Components, forms, texts, accessibility of the parts | `npm test -w apps/web` | Node | 20 s |
| API and integration tests | Rules, HTTP API, real database, **no access between companies** | `npm test -w apps/api` | PostgreSQL | 3 to 4 min |
| End-to-end checks | Real Chromium: accessibility of whole pages, page speed | `node apps/web/e2e/a11y-perf.mjs` | A built web app, Chromium | 1 to 2 min |
| Types | The code fits together | `npm run typecheck -w apps/api` | Node | 20 s |
| Supply chain | Licences, known vulnerabilities, parts list | see [below](#supply-chain) | Internet | 1 min |
| Release check | The deployed version works with the real services | [by hand](#release-check-on-staging) | Staging | 30 min |

Results on 28 December 2026: 1,376 API tests in 93 files and 162 web tests in 27 files passed, the browser checks passed, and `npm audit --omit=dev` found 0 vulnerabilities.

**What is not covered:** no automatic test goes through sign-in, API and database together in a browser. The end-to-end script replays recorded API answers. Until such a test exists, the release check on staging fills the gap.

## Unit tests, web

```bash
npm test -w apps/web                                          # all
npm test -w apps/web -- --include='**/a11y.spec.ts'           # one file
```

Add a test next to the component: `name.spec.ts`.

## API and integration tests

They drop and recreate the database `delivery_platform_test`, apply all migrations, start the API in the test process, and call it over HTTP. Azure, Keycloak, SMTP and the project tools are replaced by stand-ins.

```bash
npm test -w apps/api
cd apps/api
npx vitest run test/api-isolation.spec.ts                     # one file
npx vitest run -t 'part of a test name'                       # by name
npx vitest test/api-isolation.spec.ts                         # again at each change
```

| Setting | Default |
|---|---|
| `TEST_DATABASE_URL` | `postgresql://dp_api:dp_api@localhost:5432/delivery_platform_test` |
| `TEST_MIGRATION_DATABASE_URL` | `postgresql://dp_owner:dp_owner@localhost:5432/delivery_platform_test` |

`dp_owner` needs the right to create databases, on development machines only: `ALTER ROLE dp_owner CREATEDB`. **Never point these settings at staging or production: the database is deleted.**

Some tests watch over the design and will stop you on purpose: a company table without row-level security, a route without a declared right, a text without translation, a prompt changed without its new version.

## End-to-end checks

```bash
npm run build -w apps/web
npx playwright install --with-deps chromium      # once; without --with-deps on Windows
node apps/web/e2e/a11y-perf.mjs
```

It fails on any WCAG 2.2 AA problem, or when the first page needs more than 2.5 seconds on a slowed-down phone. After changing one of the tested pages, [record the answers again](../../../docs/quality-checks.md#the-browser-scan-without-servers).

## In each environment

| | [Windows native](../development/01-windows-native.md#10-test) | [Linux native](../development/02-linux-native.md#10-test) | [Linux + Docker](../development/03-linux-docker.md#7-test) | [Windows + Docker](../development/04-windows-docker.md#7-test-and-build) |
|---|---|---|---|---|
| Web tests | Yes | Yes | Yes | Yes, in WSL |
| API tests | With a workaround | Yes | Yes | Yes, in WSL |
| End-to-end | Yes | Yes | Yes | Yes, in WSL |
| Licence check | No, CI does it | Yes | Yes | Yes, in WSL |

## Supply chain

```bash
npm audit --omit=dev --audit-level=high                         # known vulnerabilities
node scripts/licence-check.mjs --report licence-report.csv      # licences
npm sbom --omit dev --sbom-format cyclonedx > sbom.cdx.json     # list of parts
```

For the images, before each production release (choose a current [Trivy version](https://github.com/aquasecurity/trivy/releases)):

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:<VERSION> image \
  --severity HIGH,CRITICAL --ignore-unfixed dp-api:local
```

## What CI does

On each pull request and on `main` (`.github/workflows/ci.yml`): API tests, web tests and build, browser checks, licences, parts list and vulnerabilities. Make it mandatory: *GitHub > Settings > Branches*, protect `main`, require the three CI checks and one review.

**When CI fails:** open the job, search for the first `FAIL` or `Error`, run the same command locally with the same commit. Correct the cause; never skip a test to get green.

## Release check on staging

Do it with two people in one test company, and one person in another.

- [ ] Sign in, sign out, and sign in with Microsoft Entra ID if a company uses it
- [ ] Create a business request, submit it, approve it as the other person
- [ ] Attach a file, wait for the scan, download it. Then try the [harmless EICAR test file](https://www.eicar.org/download-anti-malware-testfile/): it must stay closed
- [ ] The invitation and the notification emails arrive, with links to staging
- [ ] The person of the other company sees nothing of the first one, not even with a copied link
- [ ] Switch to French and another language
- [ ] If used: send an item to Azure DevOps, Jira or GitHub, and see a change come back
- [ ] The logs show no `ERROR`
- [ ] [Manual accessibility checks](../../../docs/quality-checks.md#manual-checks-before-each-release)
- [ ] Go back to the version before, then forward again. Both work

## Ready for production

- [ ] CI is green on the exact commit
- [ ] The release check on staging is done, with the same commit
- [ ] Each migration also works with the version that runs now
- [ ] No high or critical vulnerability with a fix available
- [ ] The tag to go back to is written down
- [ ] A backup from today exists ([check](04-backup-and-recovery.md#check-the-backups))

## References

- [Vitest](https://vitest.dev/guide/) · [Angular testing](https://angular.dev/guide/testing) · [Playwright](https://playwright.dev/docs/intro) · [WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [npm audit](https://docs.npmjs.com/cli/commands/npm-audit)
