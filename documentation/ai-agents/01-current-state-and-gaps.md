# 1. What exists today, and what is missing

The Delivery Platform already has AI help. This page describes it from the code, then lists what it lacks to become a set of cooperating agents.

**On this page:** [Short answer](#short-answer) · [How it works today](#how-it-works-today) · [What the AI can do](#what-the-ai-can-do-today) · [Context, history and memory](#context-history-and-memory) · [Validation, storage and versions](#validation-storage-and-versions) · [Security and privacy](#security-and-privacy) · [Gaps](#gaps) · [What must not change](#what-must-not-change)

## Short answer

| Question | Answer, from the code |
|---|---|
| Is AI already integrated? | **Yes.** Eleven kinds of help across the 12 stages, off by default for every company |
| Are there AI agents? | **No.** Each click sends one request about one item and gets one answer. Nothing plans, chains steps or hands work to another step |
| Which models? | None is chosen. The API can talk to Anthropic, Azure OpenAI and Mistral; the choice waits for a blind test ([ADR 0004](../../docs/adr/0004-ai-provider-choice.md)) |
| Which AI framework? | None. One vendor SDK (`@anthropic-ai/sdk`) and plain HTTPS for the other two |
| Vector database or RAG? | **No.** Context comes from the links between items, not from a search |
| Can the AI change something by itself? | **No**, and tests in CI enforce it |

This is a good base. Rights, cost control, versioned prompts, suggestions a person accepts, and an audit trail are usually the hard part of an agent project, and they are done. What is missing is mostly **orchestration**.

> "Agent" in the existing [agent hand-off](../../docs/agent-handoff.md) means something else: a file given to an outside coding agent. No agent runs inside the platform.

## How it works today

```mermaid
sequenceDiagram
  actor P as Person
  participant W as Web app, AI panel
  participant S as Drafting or quality service
  participant A as AiService
  participant D as PostgreSQL
  participant M as AI provider
  P->>W: "Draft with AI"
  W->>S: POST .../items/:itemId/ai/draft
  S->>D: load the item, its approved parents and related items
  S->>A: run(prompt id, values, sources)
  A->>D: may this person view it? AI on? budget left?
  A->>M: one request (system + user text)
  M-->>A: one answer (text holding JSON)
  A->>D: add a row to ai_requests (always, also on failure)
  A-->>S: text
  S->>S: read the JSON, drop everything not asked for
  S->>D: add a row to ai_suggestions (open)
  S-->>W: suggestion with sources and open questions
  P->>W: accept all, part, edit or reject
  W->>S: POST .../suggestions/:id/decision
  Note over P,D: The person's own autosave writes the item, never the AI
```

| Part | File | Role |
|---|---|---|
| Provider adapter | `apps/api/src/ai/provider.ts`, `providers/` | The only place that knows a vendor. `ask(system, user, maxOutputTokens)` returns text and token counts |
| `AiService` | `apps/api/src/ai/ai.service.ts` | The only way to the adapter: checks rights, switches and budget; renders the prompt; logs the request |
| Drafting | `apps/api/src/ai/drafting/` | Explain, draft, improve, add entries, translate, propose test cases |
| Quality | `apps/api/src/ai/quality/` | Review, compare with parent, summarise comments and test runs, explain checks |
| Prompt library | `apps/api/prompts/<id>/vN.md` | Versioned prompts that never change once published |
| Knowledge | `apps/api/src/ai/generated/knowledge.ts` | The guide and field help of each stage, generated from the web app's texts |
| Screen | `apps/web/src/app/features/items/ai-panel.*` | The "AI help" panel on the item page |

## What the AI can do today

| Help | Stages | Prompt | Result kept in |
|---|---|---|---|
| Explain a stage or field | All | `explain-stage` | Not kept |
| Draft empty fields | All | `draft-item` | `ai_suggestions` |
| Improve a text | All | `improve-text` | `ai_suggestions` |
| Suggest criteria, rules, risks, questions | All except QA validation | `suggest-completion` | `ai_suggestions` |
| Propose test cases | Test strategy | `propose-test-cases` | `ai_suggestions` |
| Translate | All | `translate-item` | `ai_suggestions` |
| Review quality | All | `quality-review` | `ai_findings` |
| Compare with the approved parent | Stages with a parent | `compare-parent` | Not kept |
| Summarise review comments | All | `summarise-comments` | Not kept |
| Explain check results | All | `explain-checks` | Not kept |
| Summarise a test run | QA validation | `summarise-test-run` | Not kept |

Every request, kept or not, leaves a row in `ai_requests`.

## Context, history and memory

- **Context** is chosen by code, not by the model. A draft reads the item, its approved parents and grandparents, and for later stages the related approved items of the same Feature. The limit is 12 items (`MAX_SOURCES`).
- **Knowledge** is the platform's own field help, plus the company's writing style and a glossary of up to 100 terms.
- **Conversation history: none.** Each request stands alone. "Ask again" starts over and marks the earlier suggestion as `replaced`.
- **Long-term memory: none for the AI**, but the platform has a better one: approved item versions, decisions, risks, dependencies and the links between them.

## Validation, storage and versions

| Step | How |
|---|---|
| Ask for JSON | In the prompt text. The provider is not asked to enforce it |
| Read it | `readDraftAnswer` takes the text between the first `{` and the last `}`, keeps only the fields asked for, and cuts long values |
| Unusable answer | Error `AI_UNREADABLE_ANSWER`. No second try |
| Business checks | A proposed test case for a criterion that doesn't exist is dropped. The form's own checks run when the person submits |
| Store | `ai_suggestions` keeps the original, the proposal, the sources, what was accepted and whether it was edited. A database trigger locks it once decided |
| Version | Prompt id and version, provider and model on every request; the item's version number on every suggestion |

## Security and privacy

| Subject | Today |
|---|---|
| Sign-in | Keycloak tokens. Tokens of the AI service client are refused on every endpoint |
| Rights | The AI sees only what the person who asks may view. Drafts of parents are never a source |
| Company isolation | Forced row-level security on every table, AI tables included |
| Consent | Off until a tenant admin accepts the provider's data terms. New terms version, new acceptance. One switch per project too |
| Personal data | Ids of people are left out of the material. Free text goes as it is |
| Prompt injection | Item text sits inside `<material>` tags with a rule not to follow instructions in it. The AI has no tool to misuse |
| Cost | EUR 50 per company and month at first, a warning at 80 %, a stop at 100 % |
| Keys | One `AI_API_KEY` for the platform, from Key Vault |

## Gaps

Ranked by how much they block agents. "Phase" refers to the [roadmap](09-roadmap.md).

| # | Gap | Evidence | Effect | Phase |
|---|---|---|---|---|
| G1 | **No multi-step work** | `AiService.run` makes one call; nothing chains | No "write, check, correct" | 3 |
| G2 | **One item at a time** | A suggestion belongs to an existing item | The AI can't propose the five stories of a Feature. This is the largest missing value | 3 and 4 |
| G3 | **The person waits on the web request** | Endpoints answer when the model does, up to 120 s | Fine for one draft, not for four steps in a row | 3 |
| G4 | **JSON is requested, not enforced** | The adapter has no schema parameter | More unusable answers, above all with smaller open models | 2 |
| G5 | **No setting for a self-hosted model** | `AI_PROVIDER` accepts `anthropic`, `azure-openai`, `mistral` | A workaround exists for tests only, [see below](#trying-an-open-model-without-any-code-change) | 2 |
| G6 | **One model for everything** | One `AI_MODEL` | A technical specification and a comment summary cost the same | 2 |
| G7 | **"Thinking" is not controlled** | Prompts allow 700 to 6,000 output tokens. Most recent open models think first, and those tokens count too | Answers cut off before the JSON ends | 2 |
| G8 | **A cut-off answer looks like a bad one** | `truncated` is logged, but the draft fails as `AI_UNREADABLE_ANSWER` | A wrong message for the person, and no retry with more room | 2 |
| G9 | **No automatic quality measure** | The blind test is manual | Nobody knows if a new prompt or model is worse | 2 and 6 |
| G10 | **No search over the project** | Only linked items are read | Duplicates and earlier decisions elsewhere are missed | 6 |
| G11 | **Sources above 12 are left out without a message** | `MAX_SOURCES` | A large release may be summarised without some items | 3 |
| G12 | **A rejection has no reason** | `ai_suggestions` stores only the status | Nothing to learn from | 3 |
| G13 | **`</material>` in an item's text is not neutralised** | No escaping in `apps/api/src/ai` | Someone could end the data section early. Low risk now, since the AI has no powers. To fix before agents | 2 |
| G14 | **The budget assumes a price per token** | Prices default to 0 | A self-hosted model would look free, so the monthly limit would never act | 2 |

### Trying an open model without any code change

The `mistral` setting sends a standard "chat completions" request, and its address can be changed:

```bash
AI_PROVIDER=mistral
AI_BASE_URL=https://oai.endpoints.kepler.ai.cloud.ovh.net/v1   # or http://localhost:8000/v1
AI_MODEL=Qwen3.8-27B                                           # the name the server uses
AI_API_KEY=<KEY>
```

**Use this for tests only.** Settings would show "Mistral AI" as the provider, and a company must know who really receives its text before it switches AI on. The clean solution is a small new provider ([page 7](07-integration-and-deployment.md#1-provider-any-openai-compatible-server)).

## What must not change

Decisions already taken for the platform, which this whole design respects:

1. The AI suggests, people decide. It never approves, rejects, submits or overwrites.
2. It sees only what the person who asks may see, and only approved parents.
3. It is off until a company switches it on, knowing the provider and its terms.
4. Every request is recorded, with its prompt version, model and cost.
5. Changing provider is a configuration change.
6. Data stays in the EU.

**Next:** [2. Which language model](02-llm-comparison.md)
