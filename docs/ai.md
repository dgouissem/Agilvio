# AI help: provider, switches, prompts and the blind test

Release 2, Epic 5. This page covers F5.1 (US-501 to US-504), F5.5 (US-516
to US-519), F5.2 drafting help (US-505 to US-509) and F5.3 quality checks
(US-510 to US-514). Later Features (translation, agent hand-off) build on the
same pieces.

## How it fits together

```
screen ─► API endpoint ─► AiService ─► AiProvider (adapter) ─► provider
                            │  checks company and project switches
                            │  renders a versioned prompt (apps/api/prompts)
                            └► writes one AIRequest row per call, whatever the outcome
```

- `apps/api/src/ai/provider.ts` is the adapter interface. Nothing outside
  `src/ai/providers/` knows a vendor's SDK, request format or model names
  (spec v0.8 section 7, "Neutral by design").
- `AiService` is the only way into the adapter. It refuses when AI is off for
  the company (`AI_OFF`) or the project (`AI_OFF_FOR_PROJECT`), renders the
  prompt, calls the provider with a timeout, and logs the request in
  `ai_requests`: person, project, item, purpose, prompt id and version,
  provider, model, sources, tokens, cost in euros, outcome
  (`ok`, `refused`, `truncated`, `failed`), error code and duration. The
  API role can add rows but never change or delete them.

## Configuration (US-502)

| Variable | Meaning |
| --- | --- |
| `AI_PROVIDER` | `off` (default: no AI at all), `fake` (built-in stand-in that sends nothing anywhere; tests and local development), `anthropic`, `azure-openai`, `mistral` |
| `AI_MODEL` | Model or, for Azure OpenAI, the deployment name. Defaults: `claude-opus-5-5`, `mistral-large-latest`; Azure has none |
| `AI_API_KEY` | The provider key. In Azure, an App Service Key Vault reference (`@Microsoft.KeyVault(...)`), never a value in a file |
| `AI_BASE_URL` | Endpoint. Required for Azure OpenAI: `https://<resource>.openai.azure.com/openai/v1` |
| `AI_REGION` | Where the provider processes data; shown to tenant admins (default `EU`) |
| `AI_DATA_TERMS_URL`, `AI_DATA_TERMS_VERSION` | The provider's data processing terms and their version. Change the version when the terms change: companies then have to accept the new terms to keep AI on |
| `AI_PRICE_INPUT_EUR_PER_MTOK`, `AI_PRICE_OUTPUT_EUR_PER_MTOK` | Euros per million tokens, for the cost on each AIRequest (and the monthly limit in F5.5) |
| `AI_TIMEOUT_SECONDS` | Longest wait for one answer (default 120) |

Switching provider is a configuration change: set the variables and restart.
The Anthropic adapter ignores any `ANTHROPIC_*` variables on the server, so
only the platform's configuration decides where requests go and who pays. It
asks the API to retry a declined request on a suitable model
(`fallbacks: "default"`); if the whole chain declines, the AIRequest is
logged as `refused` and nothing is shown as a suggestion.

## Company and project switches (US-503)

- AI is **off** for every company until a tenant admin switches it on in
  **Settings → AI help**. The section shows the provider, model, where data
  is processed and the data terms. Switching on needs the admin to tick that
  they have read the current terms version; the accepted version, who
  accepted and when are stored with the company settings.
- When `AI_DATA_TERMS_VERSION` changes, the section asks the admin to accept
  the new version.
- A tenant admin can keep AI out of one project with **Allow AI help in this
  project** on the project page. AI works in a project only when both are on.
- Both switches are audited: `tenant.ai_switched`, `project.ai_switched`.
- **Test the connection** sends a short check message with no company data,
  so it works before AI is switched on. It is logged as an AIRequest with
  purpose `connection_test`.

## Prompts (US-504)

See `apps/api/prompts/README.md`. In short: one folder per prompt, one file
per version, never edited once published (`versions.lock.json` and a test
enforce it), shared rules in `house-rules` included with
`{{include:house-rules}}`, people's text always inside `<material>` tags,
and coding-tool files generated into `prompts/generated` with
`npm run prompts:copilot -w apps/api`.

## Choosing the provider: the blind test (US-501)

Candidates, as spec v0.8 suggests: a model hosted on Azure, Mistral, and
Anthropic. The decision goes into `docs/adr/0004-ai-provider-choice.md`.

1. **Before you start.** A trial account for each candidate, its prices in
   euros, and its EU data terms (where data is processed, how long it is
   kept, whether it is used for training). Copy
   `apps/api/blind-test/providers.example.json`, fill it in, and put each key
   in the environment variable it names. Keys never go in the file.
2. **Items.** Decision Q5: about 20 real pilot items in English and French,
   with the pilot company's **written consent**, names and personal data
   removed. Until the consent arrives, use the 20 items written for the test
   in `apps/api/blind-test/sample-items.json` (10 English, 10 French). A file
   of real items has `"synthetic": false`, and the run refuses it without
   `--consent "<reference of the signed consent>"`.
3. **Run.** From `apps/api`:
   ```bash
   npm run ai:blind-test -- run --items blind-test/sample-items.json \
     --providers blind-test/providers.json --out ../../blind-test-run \
     --names names.txt
   ```
   `names.txt` lists people and company names to remove, one per line.
   Emails, phone numbers and IBANs are always removed. Every item is sent to
   every provider with the same prompt (`blind-test-draft`).
4. **Score.** Give the testers `sheet.md` and `scores.csv`; keep `key.json`
   with the organiser. Each draft is labelled A, B or C, shuffled per item.
   Testers score usefulness, faithfulness and language from 1 to 5.
5. **Reveal.** `npm run ai:blind-test -- reveal --dir ../../blind-test-run`
   writes `results.md`: average scores per provider (overall, English,
   French), cost per draft, seconds per draft, failures, and the EU data
   terms side by side.
6. **Decide.** Fill in ADR 0004, then set `AI_PROVIDER` and the other
   variables for the pilot.

Keep the run folder out of the repository: it holds pilot text.

## Safety, logging and cost (F5.5, US-516 to US-519)

- **AI sees only what the person may see (US-516).** `AiService.run` checks
  that the person may view the project before anything is sent, and
  `AiService.itemMaterial` is the only way to give the AI an item: it loads
  the item inside the active company, checks the person may view its stage,
  and with `approvedOnly` never returns a draft. A tenant admin who is not on
  a project can't read its items, so neither can their AI requests. Tests:
  `apps/api/test/ai-safety.spec.ts` (they run in CI and block the build).
- **Who used AI on what (US-517).** Settings → AI help → "See who used AI on
  what" (`/ai-usage`): one month at a time, totals by person, project and
  purpose, and every request with its prompt version, provider, model,
  tokens, cost and outcome. API: `GET /tenant/ai/report?month=YYYY-MM`.
- **AI can't approve, reject or overwrite (US-518).** The AI never holds a
  platform identity: its answers go back to the person who asked, as text.
  Tokens issued to the Keycloak clients in `AI_SERVICE_CLIENT_IDS` (default
  `delivery-platform-ai`) are refused on every endpoint with
  `AI_SERVICE_REFUSED`, even with a valid signature. A test also checks that
  the AI code imports nothing from items (except the stage-to-parent map in
  `items/parents.ts`), reviews or approvals and writes no item, version,
  review or comment.
- **Monthly limit (US-519, decision Q7).** Each company starts at EUR 50 a
  month (UTC calendar month). At 80 % the AI section and every AI answer
  carry a warning; at 100 % AI requests are refused with `AI_LIMIT_REACHED`
  (HTTP 429) until the 1st or until a tenant admin raises the limit (audited
  as `tenant.ai_limit_changed`; 0 pauses AI). The connection test still
  works while paused. The check runs before each request, so requests
  already running when the limit is reached can finish: the overshoot is at
  most a few requests.

## Drafting help (F5.2, US-505 to US-509)

The item page has an "AI help" panel when AI is on for the company and the
project (`GET /projects/:id/ai` says whether it is offered and why not). Code:
`apps/api/src/ai/drafting/`, `apps/web/src/app/features/items/ai-panel.ts`.

- **Ask what this needs (US-505).** Any project member can ask about the
  whole stage or one field, with an optional question. The answer comes from
  the knowledge centre text (stage guide, field help and example) in the
  person's screen language. That text is copied from the web app's
  translation files into `src/ai/generated/knowledge.ts` by
  `npm run ai:knowledge -w apps/api`; a test fails when the copy is out of
  date. Prompt `explain-stage`.
- **Draft with AI (US-506).** For the owner and contributors of an open
  draft, on all five stage forms. Without a field chosen it drafts every
  empty text field; one field can be drafted again even if filled. The
  sources are the approved parents the draft links to and their approved
  parents (for a Feature: its Epic and the Epic's business requests), plus
  the draft itself. A parent with no approved version is never used; if none
  is approved the answer is `NO_APPROVED_PARENT` and nothing is sent. Only
  text is drafted: people, links, choices, dates and numbers stay the
  person's, and fields marked `noAiDraft` in the form definition (target
  release, iteration, design links, who to ask and the answer of an open
  question) are never drafted. The AI answers in JSON; the platform keeps
  only the fields asked for, in their form's shape, and shows what the AI
  could not find as open questions. Prompt `draft-item`.
- **Improve a text (US-507).** Clearer, shorter or more precise, on one text
  field, from the text on screen. Prompt `improve-text`.
- **Suggestion panel (US-508).** Every draft or rewrite is stored as an
  `ai_suggestions` row and shown with an AI badge, its sources (item code and
  approved version) and the current value next to the suggested one. The
  person ticks the fields to keep, can edit the text first, and accepts the
  ticked fields or all, rejects, or asks again (the old suggestion closes as
  `replaced`). Accepting returns the values to the screen, which saves them
  with the normal draft autosave: the AI never writes the item. Each choice
  is audited as `ai_suggestion.decided` with the fields kept and whether they
  were edited; a database trigger keeps a decided suggestion unchanged.
- **Writing style (US-509).** Settings → AI help → Writing style: tone
  (plain, formal, friendly), level of detail (brief, standard, detailed) and
  a glossary of up to 100 terms. Every drafting prompt gets them; the quality
  checks of F5.3 will use the glossary too. Audited as
  `tenant.ai_style_changed`. API: `GET|PUT /tenant/ai/style`.

Errors the screen shows: `NO_APPROVED_PARENT`, `NOTHING_TO_DRAFT`,
`NOT_DRAFTABLE`, `NOT_IMPROVABLE`, `AI_UNREADABLE_ANSWER` (502, the answer
could not be read), `AI_REFUSED` (422, the provider declined),
`SUGGESTION_OUTDATED` (the item has a new version since). Every one of these
requests is still logged in `ai_requests` with its cost.

## Quality checks (F5.3, US-510 to US-514)

The AI help panel has a "Check with AI" row. Code: `apps/api/src/ai/quality/`.

- **Check quality (US-510).** Anyone who may read the item. The AI looks for
  missing, vague, contradictory or duplicate requirements, and glossary terms
  used with another meaning (the US-509 glossary). Each finding points to its
  field (or the whole item) and is stored in `ai_findings`; a new check
  replaces the open findings of the previous one. The owner or a contributor
  dismisses a finding with a reason (audited as `ai_finding.dismissed`; a
  trigger keeps closed findings unchanged). Prompt `quality-review`.
- **Suggest criteria and questions (US-511).** For the owner or a
  contributor of an open draft: more acceptance criteria (Given / When /
  Then rows for stories, "Given … when … then …" entries for Features), rules
  or exceptions, and open questions; dependencies come as "Depends on: …"
  open questions. It is a suggestion of kind `complete` in the same panel:
  the suggested value is the existing entries plus the new ones, and nothing
  is added until the person accepts. Fields per stage:
  `COMPLETION_FIELDS` in `drafting.service.ts`. Prompt `suggest-completion`.
- **Compare with parent (US-512).** For reviewers and anyone who may read
  the item: what the approved parents say that the item does not cover, and
  what the item says that the parents do not. Needs an approved parent
  (`NO_APPROVED_PARENT`). Not stored. Prompt `compare-parent`.
- **Summarise comments (US-513).** The open comment threads (resolved ones
  left out) as a short list of what to fix; each point links to its
  comments, which open highlighted on the item page. The comments are only
  read. Prompt `summarise-comments`.
- **Check results in plain words (US-514).** After "Check" or a stopped
  Submit, "Explain in plain words" shows an explanation under each error and
  warning, from the check's own message, the field help and the item.
  Prompt `explain-checks`; the check messages are part of the generated
  knowledge text.

All of these answer in JSON; an answer the platform can't read is
`AI_UNREADABLE_ANSWER` (502), still logged with its cost.

## Translation (F5.4, US-515)

`POST projects/:id/items/:itemId/ai/translate` with `{ to: 'en' | 'fr' }` asks for the item's text (title, text fields, lists and the text columns of tables) in the other language. It is a suggestion like any other (`ai_suggestions.kind = 'translate'`, `mode` holds the target language), so nothing changes until a person chooses to use it.

- Anyone who may read the item can ask for a translation, to read it. Saving it is for the people who may change the item.
- Glossary terms can carry an approved translation (Settings, AI writing style). The prompt tells the AI to use it. Terms found in the text that have no approved translation, and terms the AI says it kept as they were, are listed on the suggestion for a person to decide.
- Tables are sent with their text columns only; the other columns (row numbers, dates, choices) are kept from the original row by row. A list or table that comes back with a different number of entries is left out rather than lose an entry, and the panel names the fields that stay in the original language.
- A translation is taken whole, never field by field, so an item is never half in one language. The person may edit any translated text first.
- On an open draft the text, title and language go through the normal autosave. On an approved item only its owner can use a translation: the page reopens the item (US-213) and saves the translation as the new draft version, which then goes through review again. The decision is in the audit log as `ai_suggestion.decided` with `kind: translate` and `newVersion`.

## Stages 6 to 9 (F13.4, US-1307 to US-1309)

- **Stage notes.** Each new stage has a short prompt `stage-<stage>` (for
  example `stage-test-strategy`) with what the AI must know about it: never
  write design links, estimates or branch names, never invent technologies,
  never use real personal data as test data. Drafting, completion and the
  quality review insert it through `{{stageNotes}}` (draft-item,
  suggest-completion and quality-review v2). Stages 1 to 5 get an empty
  value, so their requests read as before.
- **Related approved items.** Besides the parents, a new-stage draft reads
  the approved items of the same Feature it is written against: stories for
  a design, functional specifications and stories for a technical
  specification, technical specifications for a development plan, stories
  and technical specifications for a test strategy. Drafts are never a
  source.
- **More entries** ("Suggest criteria and questions") adds screens and open
  questions to a design, risks and open questions to a technical
  specification, tasks and feature flags to a development plan, and risks to
  a test strategy. Estimates stay the team's.
- **Proposed test cases (US-1309).** `POST .../ai/test-cases` on a test
  strategy, optionally with `story` (a code). Prompt `propose-test-cases`.
  Each case names its criterion by the code the form offers
  (`US-0001/AC-2`); a case for any other criterion, or without steps or an
  expected result, is dropped. The suggestion (kind `test_cases`) arrives
  with every case unticked; the decision `{ decision: 'accept', rows: [..] }`
  adds only those rows after the draft's own cases, and the audit event
  records which rows.

## Stages 10 to 12 (F17.4, US-1707 to US-1709)

- **Stage notes and material (US-1707).** The prompts `stage-implementation`, `stage-qa-validation` and `stage-acceptance-release` go into `{{stageNotes}}` like those of stages 6 to 9. An implementation record is drafted from its approved plan and story and the Feature's approved technical specifications; a test run from its approved strategy, the Feature and its approved stories. "Suggest more" adds known issues to an implementation record and communication rows to a release. Results, evidence, defect states, acceptance and the go-live checklist are never proposed.
- **Release notes (US-1708).** On a release, "Draft the release notes" asks for a draft of the `release_notes` field. The material is the approved Features the release names, their approved stories and implementation records, and the approved test runs of their strategies, plus the release's own draft (its known issues). It arrives as an ordinary suggestion, with these items as its sources; nothing changes until the person accepts it.
- **Test run summary (US-1709).** `POST .../items/:itemId/ai/test-run-summary` (anyone who can view the project; QA validations with at least one result) sends the prompt `summarise-test-run` the run's cases with their results and stories, and its defects. The answer is a short summary, what failed, the stories at risk and what to retest. Any case, defect or story label that is not the run's own is dropped. Only the request log is written; the run is never changed.
