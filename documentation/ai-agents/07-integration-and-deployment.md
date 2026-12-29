# 7. Integration and deployment

Where the pieces go in the existing application, and how to run the model.

**On this page:** [Provider](#1-provider-any-openai-compatible-server) · [API](#2-api-and-orchestration) · [Screens](#3-screens) · [Search](#4-search) · [Local development](#5-local-development) · [Production, step A](#6-production-step-a-rent-the-model) · [Production, step B](#7-production-step-b-host-the-model) · [Monitoring](#8-monitoring) · [Quality measure](#9-measuring-quality)

> **Checked on 29 December 2026:** the tables of [page 6](06-api-and-data-model.md) were created on a copy of the real database, and row-level security worked. The vector column was replaced by a plain list, because pgvector was not available. The blind-test script ran against a stand-in server through the workaround of [page 1](01-current-state-and-gaps.md#trying-an-open-model-without-any-code-change). **No real model, GPU, OVHcloud service or Azure resource was used.** Settings marked "proposed" don't exist yet.

## 1. Provider: any OpenAI-compatible server

vLLM, Ollama and OVHcloud AI Endpoints all accept the same "chat completions" request. One new provider covers the three. The class `ChatCompletionsProvider` already does most of it.

| Setting | Status | Example |
|---|---|---|
| `AI_PROVIDER=openai-compatible` | Proposed value | |
| `AI_PROVIDER_LABEL` | Proposed | `Qwen on OVHcloud`. Shown to companies before they agree |
| `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` | Exist | |
| `AI_REGION`, `AI_DATA_TERMS_URL`, `AI_DATA_TERMS_VERSION` | Exist | `EU (OVHcloud)` |
| `AI_PRICE_INPUT_EUR_PER_MTOK`, `..._OUTPUT_...` | Exist | For an own server, **set a fair internal price**. With 0 the monthly limit never acts |
| `AI_TECHNICAL_MODEL`, and its two prices | Proposed | `DeepSeek-V4.1-Flash-1017`. Empty: use `AI_MODEL` |
| `AI_JSON_SCHEMA` | Proposed | `on`, or `off` for a server without support |
| `AI_RUNS` | Proposed | `off` until runs are released |
| `AI_RUN_CONCURRENCY`, `AI_RUN_MAX_COST_EUR` | Proposed | `2`, `0.25` |

**One company behind both models.** The two levels must run at the same provider, because companies agree to one provider and its terms. For the same reason there is **no automatic switch to another provider** when one fails: text would go to somebody the company never accepted. The person sees "AI is not available now" and works on without it.

## 2. API and orchestration

```text
apps/api/src/ai/
  agents/        new: one definition per agent
  runs/          new: run service, worker, controller
  workflows/     new: split, draft-spec, test-design ... as lists of steps
  tools/         new: read-only functions
  drafting/  quality/  providers/      exist
apps/api/src/items/
  proposals.service.ts                 new: creates the drafts a person accepted
apps/api/prompts/
  split-into-epics/  split-into-features/  split-into-stories/  criticise-proposals/   new
```

A workflow is data, so that it can be read and tested:

```ts
export const splitIntoStories: Workflow = {
  id: 'split', version: 1, from: 'feature', to: 'user_story',
  limits: { calls: 6, proposals: 10, minutes: 10 },
  steps: [
    { do: 'gather' },
    { do: 'write', agent: 'user-story-generator' },
    { do: 'write', agent: 'acceptance-criteria' },
    { do: 'check' },
    { do: 'criticise', agent: 'requirements-engineer' },
    { do: 'correct', agent: 'user-story-generator', onlyIf: 'findings' },
    { do: 'check' },
  ],
};
```

- **The worker runs inside the API process** at first, like the other background jobs. A step mostly waits for the model, so it needs little processor time.
- **Several API copies are safe**, because each run is locked while somebody works on it.
- **A separate worker** makes sense when runs disturb normal requests. It would be the same image with another start command.

## 3. Screens

| Screen | Change |
|---|---|
| Item page, AI panel | New buttons on an **approved** item: "Propose Epics", "Propose Features", "Propose stories". A short text says what is read and what it may cost |
| Run progress | The steps by name with a tick, "about a minute", Cancel. People can leave the page |
| **Proposals page** (new) | See below |
| Item created from a proposal | A line "Drafted with AI from FE-0012 version 2", with a link to the run |
| AI usage page | Runs beside single requests; share accepted per kind of help |
| Settings, AI help | Which kinds of runs the company allows |

```text
 Proposals for FE-0012  Freeze a card                         AI · 5 proposals
 Not covered by any story:  FR-06 Audit                       Sources: FS-0007 v1
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ [x] Freeze my card                                     FR-01, RULE-02    │
 │     As a card holder, I want ... so that ...                 [Edit]      │
 │     3 criteria   ? What happens to payments already authorised?          │
 ├──────────────────────────────────────────────────────────────────────────┤
 │ [ ] See my frozen cards                                FR-03             │
 │     ! Overlaps US-0031                                 [Edit] [Reject]   │
 └──────────────────────────────────────────────────────────────────────────┘
 2 selected                                [Create 2 drafts]  [Reject the rest]
```

- **Nothing is ticked at the start.** A person who must choose reads more carefully than one who only confirms.
- Findings and open questions stand beside the proposal, not on another page.
- Everything needs translations in 22 languages, keyboard use and screen reader texts, as in the rest of the app.

## 4. Search

Only in phase 6, and only if tests show that linked items are not enough. Reasons and design: [page 3](03-agent-architecture.md#search-rag).

| Place | Needed for pgvector |
|---|---|
| Local, CI | Image `pgvector/pgvector:pg16` instead of `postgres:16` |
| Azure | Add `vector` to the allowed extensions of the server |
| OVHcloud | Their documentation describes vector search in their managed PostgreSQL. Check it on the chosen plan |
| Embeddings | `bge-m3` on AI Endpoints (USD 0.01 per million tokens), or on an ordinary processor |

## 5. Local development

Keep `AI_PROVIDER=fake` as the default: fast, free, and the same in every test. Use a real model when you work on prompts.

```yaml
# Proposed addition to infra/docker-compose.dev.yml: docker compose --profile ai up -d
services:
  ollama:
    image: ollama/ollama:<VERSION>
    profiles: [ai]
    ports: ['127.0.0.1:11434:11434']
    volumes: ['ollama:/root/.ollama']
volumes:
  ollama:
```

```bash
docker compose -f infra/docker-compose.dev.yml --profile ai exec ollama ollama pull qwen3.5:9b
# apps/api/.env (proposed provider)
AI_PROVIDER=openai-compatible
AI_BASE_URL=http://localhost:11434/v1
AI_MODEL=qwen3.5:9b
AI_API_KEY=not-used
```

| Computer | Model | Expect |
|---|---|---|
| No graphics card | `fake`, or AI Endpoints with invented data | A local model works, but slowly |
| Graphics card with 8 to 12 GB | `qwen3.5:9b` (6.6 GB) | Good for prompts and shapes, **not to judge quality** |
| 24 GB, or a Mac with 32 GB | Qwen3.8-27B in 4 bits (18 GB) | Close to production, with short texts |

Check the context length Ollama uses (`OLLAMA_CONTEXT_LENGTH`): with a short one, long specifications lose their beginning.

## 6. Production, step A: rent the model

```mermaid
flowchart LR
  subgraph AZ["Azure, Paris"]
    W[Web app] --> A[API and run worker]
    A --> P[(PostgreSQL)]
    A --> K[Key Vault<br/>AI key]
  end
  subgraph OVH["OVHcloud, EU"]
    E[AI Endpoints<br/>Qwen3.8-27B<br/>DeepSeek-V4.1-Flash]
  end
  A -->|HTTPS, text of the items needed| E
```

1. Create an OVHcloud Public Cloud project and an AI Endpoints key.
2. Read the contract and the data processing agreement: place of processing, storage, subcontractors.
3. Put the key in Key Vault, as `extraApiSecrets` in `infra/azure/apps.bicep`.
4. Set the values above through `extraApiSettings`, with a new `AI_DATA_TERMS_VERSION`.
5. Use **Settings, AI help, Test the connection**.
6. Each company's admin reads the terms and switches AI on.

The same works when the platform itself runs on OVHcloud: the settings go into `api.env`.

**When a model is retired:** test the new version with the measure in section 9, change `AI_MODEL`, and record it in the model register.

## 7. Production, step B: host the model

For a customer who requires that no text leaves the environment, or from about 100,000 drafts a month.

```yaml
# On a GPU server, reachable only from the API's private network. Not tried yet.
services:
  vllm:
    image: vllm/vllm-openai:v0.36.0
    command: >
      --model Qwen/Qwen3.8-27B-FP8
      --served-model-name Qwen3.8-27B
      --max-model-len 65536
      --reasoning-parser qwen3
      --default-chat-template-kwargs '{"enable_thinking": false}'
      --api-key ${VLLM_API_KEY}
    environment:
      HF_HUB_OFFLINE: '1'          # after the first download
    volumes: ['/srv/models:/root/.cache/huggingface']
    ports: ['10.0.0.5:8000:8000']  # the private address
    deploy:
      resources:
        reservations:
          devices: [{ driver: nvidia, count: 1, capabilities: [gpu] }]
```

| Where | Machine | Price per month, always on | Note |
|---|---|---|---|
| OVHcloud | 1 × H100, 80 GB | about EUR 2,044 | **Recommended for step B** |
| OVHcloud | 1 × L40S, 48 GB | about EUR 1,022 | Fits, with less room for parallel requests |
| Azure Paris | 1 × A100, 80 GB (`NC24ads_A100_v4`) | about EUR 3,146 | Everything stays in Azure |
| Azure Container Apps, Paris | T4, 16 GB, pays only while used | Depends on use | Too small for this model |

- **Keep a copy of the model file and its checksum** in your own storage. Check that the FP8 file comes from the maker's own page.
- **One machine means AI stops when it stops.** That is acceptable: every function of the platform works without AI. Two machines only for a contract that asks for it.
- Use safetensors files only, and never the option that runs code delivered with a model.
- DeepSeek-V4.1-Flash needs about eight such GPUs. In step B, Qwen3.8-27B does the technical work too.

## 8. Monitoring

| Watch | Source | Act when (proposed) |
|---|---|---|
| Failed requests | `ai_requests.outcome` | Above 5 % in an hour |
| Cut-off or unreadable answers | Same, and run steps | Above 2 % in a day |
| Duration | `duration_ms` | Slowest 5 % above 60 s |
| Runs waiting | `ai_runs` | Oldest above 5 minutes |
| Cost | `cost_eur` per company | The existing 80 % warning |
| GPU, queue | vLLM's `/metrics` | Queue for 10 minutes |

On Azure, add these as alerts beside those in `infra/azure/monitoring.bicep`. Logs hold ids and numbers, **never prompt or item text**.

## 9. Measuring quality

Nobody should change a prompt or model on a feeling.

**1. Fixed examples.** Start from the 20 invented items in `apps/api/blind-test`, and add about 10 complete chains: request, Epic, Feature, specification, expected stories, some with a planted contradiction or a missing rule.

| Measure | Counted by | First target (proposed) |
|---|---|---|
| Readable, correct shape | Code | 99 % |
| Codes and personas exist | Code | 100 % after the check |
| Requirements covered, or reported as not covered | Code | 100 % |
| Planted problems found | Code | 70 % |
| Invented facts | Person, on a sample | None serious |
| Right language | Person | 100 % |

A second model may pre-sort answers for a person. It must not be the only judge: published tests show only moderate agreement with people.

**2. Real use.** Accepted without change, accepted after editing, rejected, and why. This data exists already for suggestions. Under 40 % accepted for a kind of help means: improve it or remove it.

**When to run it:** before each new prompt version, model, or model server version. Not in every CI build, because it costs money and varies. CI keeps using `fake`.

**Next:** [8. Security and governance](08-security-and-governance.md)
