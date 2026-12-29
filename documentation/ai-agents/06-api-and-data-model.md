# 6. API and data model

**Proposed.** Nothing on this page exists yet, except where it says so. It follows the style of the current API and database.

**On this page:** [Tables](#tables) · [Endpoints](#endpoints) · [Asking the model for a fixed shape](#asking-the-model-for-a-fixed-shape) · [An agent's answer](#an-agents-answer) · [Later](#later-prioritisation-and-search) · [Rules that tests enforce](#rules-that-existing-tests-enforce)

## Tables

Three new tables. A run has steps and produces proposals; each model call stays a row in the existing `ai_requests`.

```mermaid
erDiagram
  PROJECT ||--o{ AI_RUN : has
  ITEM ||--o{ AI_RUN : "starts from"
  AI_RUN ||--|{ AI_RUN_STEP : "consists of"
  AI_RUN_STEP |o--o| AI_REQUEST : "one model call"
  AI_RUN ||--o{ AI_PROPOSAL : produces
  AI_PROPOSAL |o--o| ITEM : "becomes a draft"
  ITEM ||--o{ AI_SUGGESTION : "exists today"
  AI_REQUEST ||--o{ AI_SUGGESTION : "exists today"
  AI_RUN {
    uuid id
    text workflow
    int workflow_version
    text status
    int source_version
    uuid created_by
  }
  AI_RUN_STEP {
    int seq
    text agent
    text status
    jsonb output
  }
  AI_PROPOSAL {
    text stage
    text title
    jsonb data
    jsonb findings
    text status
    uuid created_item_id
  }
```

| Table | Purpose |
|---|---|
| `ai_runs` | One piece of work somebody asked for, and its state |
| `ai_run_steps` | What each step did. Makes a run explainable and lets it continue after a crash |
| `ai_proposals` | An item that doesn't exist yet. `ai_suggestions` can't hold it: a suggestion always belongs to an existing item |

```sql
-- Proposed migration.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

CREATE TABLE ai_runs (
  id                UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id),
  project_id        UUID NOT NULL,
  item_id           UUID NOT NULL,              -- the approved item it starts from
  source_version    INTEGER NOT NULL,
  workflow          TEXT NOT NULL,              -- split, draft_spec, ...
  workflow_version  INTEGER NOT NULL,
  options           JSONB NOT NULL DEFAULT '{}',
  status            TEXT NOT NULL DEFAULT 'queued',
  error_code        TEXT,
  cost_limit_eur    NUMERIC(8,4) NOT NULL,
  locked_until      TIMESTAMPTZ(3),
  created_by        UUID NOT NULL REFERENCES users(id),
  created_at        TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  finished_at       TIMESTAMPTZ(3),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)    REFERENCES items (tenant_id, id),
  CHECK (status IN ('queued','running','ready','closed','expired','failed','stopped'))
);
-- One open run per item and workflow: a double click starts one run.
CREATE UNIQUE INDEX ai_runs_one_open ON ai_runs (tenant_id, item_id, workflow)
  WHERE status IN ('queued', 'running');
CREATE INDEX ai_runs_due ON ai_runs (tenant_id, status, created_at);

CREATE TABLE ai_run_steps (
  tenant_id      UUID NOT NULL REFERENCES tenants(id),
  run_id         UUID NOT NULL,
  seq            INTEGER NOT NULL,
  step           TEXT NOT NULL,                 -- gather, write, check, criticise, correct
  agent          TEXT,                          -- null: done by code
  agent_version  INTEGER,
  ai_request_id  UUID REFERENCES ai_requests(id),
  sources        JSONB NOT NULL DEFAULT '[]',
  output         JSONB,
  status         TEXT NOT NULL CHECK (status IN ('done', 'failed')),
  created_at     TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq),
  FOREIGN KEY (tenant_id, run_id) REFERENCES ai_runs (tenant_id, id)
);

CREATE TABLE ai_proposals (
  id               UUID PRIMARY KEY,
  tenant_id        UUID NOT NULL REFERENCES tenants(id),
  run_id           UUID NOT NULL,
  position         INTEGER NOT NULL,
  stage            TEXT NOT NULL,
  title            TEXT NOT NULL,
  data             JSONB NOT NULL,              -- form fields of that stage
  reason           TEXT,                        -- why it is a separate item
  sources          JSONB NOT NULL DEFAULT '[]',
  findings         JSONB NOT NULL DEFAULT '[]', -- what the critic still says
  open_questions   JSONB NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open', 'accepted', 'rejected', 'expired')),
  edited           BOOLEAN NOT NULL DEFAULT false,
  reject_reason    TEXT,
  created_item_id  UUID,
  decided_by       UUID REFERENCES users(id),
  decided_at       TIMESTAMPTZ(3),
  FOREIGN KEY (tenant_id, run_id)          REFERENCES ai_runs (tenant_id, id),
  FOREIGN KEY (tenant_id, created_item_id) REFERENCES items (tenant_id, id)
);

-- Company isolation, the same for each of the three tables.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_runs', 'ai_run_steps', 'ai_proposals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app.current_tenant_id())
                    WITH CHECK (tenant_id = app.current_tenant_id())', t || '_tenant_isolation', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON ai_runs, ai_proposals TO dp_app;
GRANT SELECT, INSERT ON ai_run_steps TO dp_app;   -- steps are never changed
```

Add a trigger that locks a decided proposal, like the one on `ai_suggestions`. Also give `ai_suggestions` a `reject_reason` (gap G12).

**How long to keep it.** Proposals and steps contain project text. Proposed: delete the `output` of steps after 90 days, keep the rest as long as the project. A company's export and erasure already work through all company tables; a test must prove it for these.

## Endpoints

Under `/api/v1`, with the `X-Tenant-Id` header and sign-in as today.

| Method and path | Does | Right |
|---|---|---|
| `POST /projects/:id/items/:itemId/ai/runs` | Start a run | Create in the target stage |
| `GET /projects/:id/ai/runs/:runId` | State, steps, proposals | View the project |
| `POST /projects/:id/ai/runs/:runId/cancel` | Stop it | Who started it, or a project admin |
| `GET /projects/:id/items/:itemId/ai/runs` | Runs of an item | View |
| `POST /projects/:id/ai/runs/:runId/decisions` | Accept, edit or reject; creates the drafts | Create in the target stage |

**Start**

```http
POST /api/v1/projects/6f…/items/a1…/ai/runs
{ "workflow": "split", "options": { "to": "user_story", "max": 8, "note": "Keep the audit rules in one story" } }

202 Accepted
{ "id": "0c…", "status": "queued", "costLimitEur": 0.25 }
```

**Read.** The web app asks every 3 seconds while the run is open. A notification tells people who left the page.

```json
{
  "id": "0c…",
  "status": "ready",
  "source": { "code": "FE-0012", "versionNumber": 2 },
  "steps": [
    { "seq": 1, "step": "gather", "agent": null, "status": "done" },
    { "seq": 2, "step": "write", "agent": "user-story-generator", "status": "done" },
    { "seq": 3, "step": "check", "agent": null, "status": "done" },
    { "seq": 4, "step": "criticise", "agent": "requirements-engineer", "status": "done" }
  ],
  "costEur": 0.041,
  "notCovered": ["FR-06"],
  "leftOut": [],
  "proposals": [
    {
      "id": "7b…",
      "stage": "user_story",
      "title": "Freeze my card",
      "data": {
        "need": "freeze my card in the app",
        "benefit": "nobody can use it when I lost it",
        "acceptance_criteria": [
          { "given": "my card is active", "when": "I choose Freeze card and confirm", "then": "new card payments are refused within 1 minute" }
        ]
      },
      "reason": "Delivers value alone; unfreezing can follow",
      "sources": [{ "code": "FS-0007", "versionNumber": 1, "refs": ["FR-01", "RULE-02"] }],
      "findings": [],
      "openQuestions": ["What happens to payments already authorised?"],
      "status": "open"
    }
  ]
}
```

**Decide**

```http
POST /api/v1/projects/6f…/ai/runs/0c…/decisions
{
  "decisions": [
    { "proposalId": "7b…", "decision": "accept", "title": "Freeze my card", "values": { "benefit": "nobody can pay with a card I lost" } },
    { "proposalId": "8c…", "decision": "reject", "reason": "Same as US-0031" }
  ]
}

200 OK
{ "created": [{ "proposalId": "7b…", "itemId": "d4…", "code": "US-0044", "status": "draft" }], "rejected": 1 }
```

This endpoint belongs to the **items** module, not to `src/ai`. It creates each draft through the same code as "New item", with the person as owner, checks the values against the form, and does it all or nothing.

**Errors:** the existing ones (`AI_OFF`, `AI_OFF_FOR_PROJECT`, `AI_LIMIT_REACHED`, `NO_APPROVED_VERSION`), plus:

| Code | Status | Meaning |
|---|---|---|
| `AI_RUN_ALREADY_OPEN` | 409 | One is waiting or running; its id is in the answer |
| `AI_RUN_OUTDATED` | 409 | The source item has a newer approved version. The person can continue after a warning, or start again |
| `AI_ANSWER_CUT_OFF` | 502 | The answer was too long, also after one retry |

**Audit:** `ai_run.started`, `ai_run.cancelled`, `ai_proposal.decided`. The usual `item.created` gets the proposal's id.

## Asking the model for a fixed shape

Today the shape is in the prompt only. Add it to the request as well (gaps G4, G6, G7):

```ts
export interface AiAsk {
  system: string;
  user: string;
  maxOutputTokens: number;
  signal?: AbortSignal;
  /** New: the server only lets the model write JSON of this shape. */
  schema?: { name: string; json: Record<string, unknown> };
  /** New: which configured model. */
  level?: 'standard' | 'technical';
  /** New: reason before answering. Off by default. */
  thinking?: boolean;
}
```

What the new provider sends:

```json
{
  "model": "Qwen3.8-27B",
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "…" }],
  "max_tokens": 4000,
  "response_format": { "type": "json_schema", "json_schema": { "name": "stories", "schema": { } } },
  "chat_template_kwargs": { "enable_thinking": false }
}
```

- **Build the schema from the form definitions**, as `shapeFor` builds the example today. One source for both.
- **Keep the existing reader as a second check.** A schema guarantees the shape, not the sense. `FS-0007/FR-99` has a valid shape and doesn't exist.
- The exact switch for thinking differs by server. It belongs in the provider file, nowhere else.
- Count thinking in the limit, or an answer ends too early.

## An agent's answer

```ts
import { z } from 'zod';

export const storyProposals = z.object({
  stories: z.array(z.object({
    title: z.string().min(1).max(120),
    persona: z.string(),                       // must be an actor of the approved specification
    need: z.string().max(120),
    benefit: z.string().max(120),
    description: z.string().max(4000),
    acceptanceCriteria: z.array(z.object({
      given: z.string().min(1),
      when: z.string().min(1),
      then: z.string().min(1),
    })).min(1).max(7),
    covers: z.array(z.string()),               // FR-01, RULE-02: checked by code
    reason: z.string().max(300),
    openQuestions: z.array(z.string().max(300)).max(5),
  })).max(10),
  notCovered: z.array(z.string()),
});

export const jsonSchema = z.toJSONSchema(storyProposals);
```

After the model answers, code drops or marks: unknown requirement codes, personas that aren't in the specification, titles that equal an existing story, and rows with an empty part. `notCovered` is **recalculated by code**; the model's list is only a hint.

## Later: prioritisation and search

Only if [decision 2](09-roadmap.md#decisions-needed) is yes:

| Table | Main columns |
|---|---|
| `item_scores` | `item_id`, `method` (`wsjf`), `inputs` (value, time, risk, size), `result`, `advice` (AI scores with reasons), `set_by` |

Only when search is built (phase 6):

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE ai_chunks (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id),
  project_id      UUID NOT NULL,
  item_id         UUID NOT NULL,
  version_number  INTEGER NOT NULL,
  field           TEXT NOT NULL,
  content         TEXT NOT NULL,
  embedding       vector(1024) NOT NULL,   -- bge-m3
  model           TEXT NOT NULL,           -- a new model means new vectors for all
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE INDEX ai_chunks_scope ON ai_chunks (tenant_id, project_id);

-- Exact search inside one project.
SELECT item_id, field, content, embedding <=> $1 AS distance
FROM ai_chunks WHERE project_id = $2 ORDER BY distance LIMIT 8;
```

It needs the same isolation rules as above. When a newer version is approved, the chunks of the old one are replaced.

## Rules that existing tests enforce

| Test | Asks of the new code |
|---|---|
| `rls-coverage.spec.ts` | Every new table has `tenant_id` and forced row-level security |
| `route-coverage.spec.ts` | Every endpoint declares its right |
| `ai-safety.spec.ts` | Nothing in `src/ai` writes items or imports the items, review or approval code. **This is why accepting lives in the items module** |
| `ai-prompts.spec.ts` | Published prompts don't change; new ones are recorded |

**Next:** [7. Integration and deployment](07-integration-and-deployment.md)
