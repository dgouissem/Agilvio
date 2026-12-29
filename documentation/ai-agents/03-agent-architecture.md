# 3. Agent architecture

**On this page:** [The idea](#the-idea) · [Overview](#overview) · [What an agent is](#what-an-agent-is) · [How a run works](#how-a-run-works) · [Communication](#how-agents-communicate) · [Human approval](#human-approval) · [Framework](#framework-our-own-small-runner) · [Memory](#memory) · [Search (RAG)](#search-rag) · [Observability](#observability)

## The idea

**Nine agents, one small runner, no free conversation between agents.**

An agent here is a **role with a job description**: a prompt, what it may read, and the exact shape of its answer. A **run** is a short, fixed series of steps, such as *write, check, criticise, correct*. Code decides the order. People decide what becomes real.

An everyday example: in a kitchen the order goes on a ticket, each station does its part, and the chef tastes before the plate leaves. Nobody holds a meeting for each dish. In the platform: the User Story Generator writes five stories for a Feature, code checks them, the Requirements Engineer criticises them, the generator corrects once, and the Product Owner ticks the three to keep.

**Why not agents that talk freely and decide who works next?**

- The lifecycle already fixes who works after whom. There is nothing for the agents to negotiate.
- A fixed series can be tested, priced, stopped and explained to a customer.
- Research supports it. With an equal budget, [single agents match or beat multi-agent systems](https://arxiv.org/abs/2604.02460) on multi-step reasoning. In [another comparison](https://arxiv.org/pdf/2606.05670), five of six multi-agent set-ups scored below a single agent, one of them using over four times the tokens.

A second role is still worth its cost when it brings a **different view**: writing and criticising. That is the only place this design uses it.

## Overview

New parts are marked "new". Everything else exists.

```mermaid
flowchart TB
  P([Person]) --> W[Web app<br/>AI panel, proposals page: new]
  W --> API[API controllers<br/>sign-in, rights]
  API --> DS[Drafting and quality services<br/>one step, answer at once]
  API --> RS[Run service: new<br/>start, status, cancel]
  RS --> DB[(PostgreSQL<br/>row-level security)]
  WK[Run worker: new<br/>in the API process] --> DB
  WK --> AG[Agent definitions: new<br/>role, prompt, inputs, answer shape]
  WK --> TL[Read-only tools: new<br/>items, trace, form checks, search]
  TL --> DB
  AG --> AS[AiService<br/>rights, switches, budget, log]
  DS --> AS
  AS --> AD[Provider adapter]
  AD --> L1[Open model rented in the EU]
  AD -.-> L2[Own vLLM server]
  AD -.-> L3[Anthropic, Azure OpenAI, Mistral]
  W --> IS[Items module<br/>creates the drafts a person accepted]
  IS --> DB
```

Three properties to notice:

1. **`AiService` stays the only door to a model.** Every step of a run passes the same checks as a click today.
2. **Only the items module writes items**, in the person's name, after their choice.
3. **No new service to operate** for the first version: no Python, no Redis, no separate vector database.

## What an agent is

A definition in code, reviewed in a pull request like everything else:

```ts
// apps/api/src/ai/agents/user-story-generator.ts (proposed)
export const userStoryGenerator: AgentDefinition = {
  id: 'user-story-generator',
  version: 1,
  prompt: 'split-into-stories',      // apps/api/prompts/split-into-stories/vN.md
  level: 'standard',                 // which model: standard | technical
  thinking: true,
  reads: ['feature', 'functional_spec', 'epic'], // approved versions only
  tools: ['item_material', 'existing_children'],
  answer: storyProposals,            // a zod schema, sent to the server as JSON Schema
};
```

| Rule | Reason |
|---|---|
| Agents hold no state and no rights of their own | They act for the person who asked |
| Tools only read | A misled agent can't do harm |
| Code calls the tools before the step | The model can't fetch something unexpected |
| The answer has a fixed shape | It can be checked, stored and compared |
| A new agent is a definition and a prompt | No new infrastructure |

The nine agents are in [page 4](04-agent-catalogue.md).

## How a run works

```mermaid
stateDiagram-v2
  [*] --> queued: a person starts it
  queued --> running: the worker takes it
  running --> running: next step
  running --> ready: proposals saved
  running --> failed: a step failed for good
  running --> stopped: cancelled, over budget,<br/>or right withdrawn
  ready --> closed: every proposal decided
  ready --> expired: 30 days without a decision
  failed --> queued: the person tries again
```

The standard run, "split", used for Business request to Epics, Epic to Features, and Feature to Stories:

| Step | Done by | What happens |
|---|---|---|
| 1. Gather | Code | Load the approved item, its parents, and the children that exist already. Say so if something was left out |
| 2. Write | Agent (writer) | Proposals in the fixed shape |
| 3. Check | Code | Shape, lengths, known codes, the form's own checks, no copy of an existing child |
| 4. Criticise | Agent (critic) | Findings per proposal: missing, vague, contradictory, duplicate, not in the source |
| 5. Correct | Agent (writer) | **Once**, and only if there are findings |
| 6. Save | Code | Proposals with their sources and remaining findings. The person gets a notification |

Limits, so that a run always ends: at most 6 model calls, one correction, 10 proposals, a maximum cost per run, and 10 minutes.

**The worker copies a pattern the platform already uses.** `sync_jobs` takes work from PostgreSQL with `FOR UPDATE SKIP LOCKED`, works with several API copies, and takes over a job whose worker died. Runs get **their own table and loop**: a model step can take a minute and must not delay the Jira or Azure DevOps sync.

After a crash, a run continues at the first step without a saved result. A step in progress may be paid twice, which is harmless: nothing visible happens before step 6.

**Rights are checked again at each step**, with the person who started the run. If they left the project meanwhile, the run stops.

## How agents communicate

Through saved, typed results. Never through chat.

```mermaid
sequenceDiagram
  participant R as Runner (code)
  participant G as User Story Generator
  participant Q as Requirements Engineer
  participant D as ai_run_steps
  R->>G: approved Feature + specification
  G-->>R: 5 stories (JSON)
  R->>R: check shape and rules
  R->>D: save step 2
  R->>Q: the stories + the same sources
  Q-->>R: 3 findings, each pointing to a story and a field
  R->>D: save step 4
  R->>G: the stories + the findings
  G-->>R: corrected stories
  R->>R: check again
  R->>D: save step 5 and the proposals
```

Each result can be read later: which agent, which prompt version, which model, which sources, what it cost. That is what makes a proposal **explainable**.

The Agent2Agent (A2A) and Model Context Protocol (MCP) standards are not needed inside one application. MCP becomes useful if outside coding agents should read approved items. That would be a separate, read-only project after the pilot.

## Human approval

**One run per stage, never one run through all stages.** The platform's existing approval sits between two runs:

```mermaid
flowchart LR
  A[Approved Feature] --> R1[Run: split into stories]
  R1 --> G1{{Gate 1<br/>a person picks<br/>and edits}}
  G1 --> D[Draft stories]
  D --> G2{{Gate 2<br/>Submit:<br/>the form's checks}}
  G2 --> V[In review]
  V --> G3{{Gate 3<br/>approvers decide,<br/>nobody their own}}
  G3 --> AP[Approved story]
  AP --> R2[Next run]
```

A run only reads **approved** versions, so an unapproved idea can't flow on by itself. And because a run ends before a gate, it never has to sleep for days until somebody decides. This makes the technical side much simpler.

## Framework: our own small runner

| Framework | Version, date | Licence | Language | For this project |
|---|---|---|---|---|
| **Own runner in NestJS** | | | TypeScript | **Recommended.** Uses the database, rights and job pattern that exist |
| **LangGraph.js** | 1.8.2, 22 Dec 2026 | MIT | TypeScript | **Second choice.** Good for pauses, branches and loops |
| LangGraph (Python) | 1.3.6, 22 Dec 2026 | MIT | Python | A second language and service |
| CrewAI | 1.15.56, 27 Dec 2026 | MIT | Python | Role idea close to ours, but same objection |
| AutoGen | 0.7.5, Sept 2025 | MIT | Python | **Do not use.** Archived by Microsoft, no security fixes |
| Microsoft Agent Framework | 1.29.0, 18 Dec 2026 | MIT | Python, .NET | AutoGen's successor. No supported TypeScript version |
| Mastra | 1.91.0, 18 Dec 2026 | Apache 2.0, some parts under its own licence | TypeScript | Complete, but brings its own memory and storage next to ours |
| OpenAI Agents SDK | 0.25.0, 21 Dec 2026 | MIT | TypeScript | Made for tool-using assistants, not fixed series |
| Vercel AI SDK | 7.1.22, 29 Dec 2026 | Apache 2.0 | TypeScript | Good adapters; ours exists and is small |

**Why not LangGraph.js, the best known?** Three reasons from this code:

1. **Company isolation.** Its PostgreSQL storage creates four tables without a company column. Here every company table must have one, protected by row-level security, and a test (`rls-coverage.spec.ts`) enforces it for the main schema. LangGraph's tables would need a separate schema and our own protection.
2. **Its main strength is not needed.** It can pause a run until a person answers. Here the pause is the approval that already exists.
3. **Two truths.** State would live in its tables and in ours.

The own runner is a few hundred lines, in a pattern the project knows. The price: we maintain it.

**Change to LangGraph.js if** two of these become true: runs need branches the model chooses, a person must answer in the middle of a run, or more than about ten workflows exist. Agent definitions and prompts would stay as they are.

## Memory

| Kind | Solution | Status |
|---|---|---|
| Within a run | Saved step results | New |
| Of the project | Approved versions, decisions, risks, dependencies and links | Exists |
| Of the company | Writing style and glossary | Exists |
| From experience | What people accept, change and reject, with a short reason. **Read by people who improve prompts, not fed back automatically** | Reason is new |
| Conversations | **None.** A box "what should be different?" on "Ask again" covers the need | Small addition |

There is deliberately no hidden AI memory. If something matters, it belongs in an item, where people can see, correct and approve it.

## Search (RAG)

RAG means: search for the relevant texts first, then give them to the model.

**Follow the links first, search second.** For a story, the approved Feature is the right source, not the text that sounds most similar. The platform has those links, so RAG is **not needed for the first agents**.

It helps later, for things nobody has linked: "is there a similar request already?", "did we decide this before?", and attachments.

| Choice | Decision |
|---|---|
| Where | **pgvector in the existing PostgreSQL.** Same isolation, same backup. No separate vector database |
| What is indexed | Approved versions and decisions, field by field. Drafts never |
| How to find | PostgreSQL text search and vectors together: codes and exact words with the first, meaning and other languages with the second |
| Limits | Always one company and one project, and the same view right as the screen |
| Vector index | **None at first.** Within one project an exact search is small, and approximate indexes filter *after* searching, so they can miss results |
| Model | `bge-m3` |
| Shown to people | Every text found is a source with its code and version |

Before starting: PostgreSQL on Azure needs the extension allowed (0.8.7 is offered). The local `postgres:16` image doesn't contain it and would become `pgvector/pgvector:pg16`, also in CI.

## Observability

Extend what exists instead of adding a tool:

| Question | Answer from |
|---|---|
| What did the AI do, for whom, at what cost? | `ai_requests` and the usage page, plus the run and step |
| Why was this proposed? | The run page: steps, sources, findings |
| Are people satisfied? | Share accepted, edited and rejected, per agent and prompt version. `ai_suggestions` already holds the data |
| Is the model healthy? | Failures, cut-off answers and duration; vLLM's own metrics when self-hosted |

**Langfuse** (MIT, some parts under its own licence) is a good open tool, but not for now. It needs more databases, and customer text would lie in a second place without the platform's isolation.

**Next:** [4. The nine agents](04-agent-catalogue.md)
