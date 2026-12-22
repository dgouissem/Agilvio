# Release 1 quality checks (US-420)

These checks run in CI (`.github/workflows/ci.yml`) on every pull request
and on `main`. A failure blocks the merge. The targets come from spec v0.8,
section 13.

| Check | Where | Fails when |
|---|---|---|
| WCAG 2.2 AA, components | `apps/web/src/app/a11y.spec.ts` (axe-core in the unit tests) | Any axe violation tagged WCAG 2.0, 2.1 or 2.2 A or AA, on every form field type (editable and read-only), the help page and the export dialog. Colour contrast is checked in the browser scan instead. |
| WCAG 2.2 AA, pages | `apps/web/e2e/a11y-perf.mjs` (axe-core in Chromium) | Any violation, colour contrast included, on the signed-in pages listed in `e2e/pages.mjs`. These are home, project, three item pages, My work, search, help, approval rules and audit log. |
| Page load | `apps/web/e2e/a11y-perf.mjs` | Largest Contentful Paint of the first page is over 2.5 s. This is the median of three loads on a throttled "slow 4G" phone: 150 ms latency, 1.6 Mbit/s, CPU four times slower. |
| Bundle size | `apps/web/angular.json` budgets | The initial JavaScript and CSS is over 850 kB. CI warns from 780 kB. |
| API response times | `apps/api/test/performance.spec.ts` | On a 300-item project, the 95th percentile of reads is over 500 ms or of draft saves over 1 s. The reads are items, dashboard, one item, traceability, My work and search. |
| Missing texts (US-803) | `apps/api/test/web-texts.spec.ts` | A screen names a translation key, `t('…')` or `translate('…')` in full, that has no text in English or French. The web test `i18n.spec.ts` also fails when the two languages differ in keys or placeholders. |
| Release 2 readiness (US-802, US-804) | `apps/api/test/release2-readiness.spec.ts` | An integration action has no audit event, a stand-in is accepted in production, or the API's database role may delete the records of what it sent or linked. |
| Licences | `scripts/licence-check.mjs` | A shipped package's licence is not on the permissive list and has no reviewed entry in `licence-exceptions.json`. CI keeps `licence-report.csv`. |
| SBOM | `npm sbom` (CycloneDX) | Never fails. CI keeps `sbom.cdx.json`. |
| Vulnerabilities | `npm audit --omit=dev --audit-level=high` | A shipped package has a known high or critical vulnerability. |

## The browser scan without servers

The scan doesn't need a database or Keycloak. A stand-in sign-in server
answers the code flow. The API's answers are replayed from
`apps/web/e2e/fixtures.json`, which was recorded from the development seed.
When those pages change, record the answers again with the local stack
running: API on port 3000, web app on 4200, Keycloak with the dev realm.

```
node apps/web/e2e/record-fixtures.mjs
```

## Manual checks before each release

Automated scans find only some accessibility problems. Before a
release, one person goes through these by hand, in English and in French:

- **Keyboard only.** Sign in, create a business request, fill every field type, attach a link, submit, approve as another person, and export. Focus is always visible, nothing traps it, and the order follows the page.
- **Screen reader** (NVDA with Firefox, or VoiceOver with Safari). Every field reads its label, required mark, help and errors. Status changes and autosave messages are announced.
- **Zoom.** At 200% zoom and at 320 px width, nothing is cut off and nothing needs horizontal scrolling, except the wide tables.
