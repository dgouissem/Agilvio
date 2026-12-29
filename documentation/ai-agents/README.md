# AI agents and language models

How AI agents can help teams turn a business need into an approved, traceable backlog in the Delivery Platform, with open-weight models that can be self-hosted.

> **Status: proposal, 29 December 2026.** No application code was changed. Text about today's platform comes from the code; everything marked "proposed" or "new" doesn't exist yet.

## In one minute

- **The platform already has AI help,** with rights, budget, versioned prompts and an audit trail. It has **no agents**: one click, one request, one item.
- **Add nine agents as roles, run by one small program of our own.** They work in fixed steps: write, check, criticise, correct. They don't chat with each other and don't decide.
- **People keep every decision.** They pick proposals, edit them, submit and approve, as today.
- **Model: start with Qwen3.8-27B** (Apache 2.0), rented in the EU from OVHcloud for a cent or two per draft. For technical specifications, DeepSeek-V4.1-Flash (MIT). An own GPU server costs about EUR 2,000 a month and can come later. **The blind test must confirm the choice.**
- **Build first:** "Propose stories" from an approved Feature, with three agents.

```mermaid
flowchart LR
  A[Approved item] --> B[Agents write<br/>and criticise]
  B --> C[Code checks]
  C --> D{{A person picks<br/>and edits}}
  D --> E[Drafts]
  E --> F{{Approvers<br/>decide}}
  F --> G[Approved items,<br/>source of the next run]
```

## What to do now

**Answer the five questions in [Decisions needed](09-roadmap.md#decisions-needed)**, for example "1A, 2A, 3A, 4A, 5A". Then the backlog for phase 2 can be written.

## Documents

| | Document | Answers |
|---|---|---|
| 1 | [Current state and gaps](01-current-state-and-gaps.md) | What AI does today, and what is missing |
| 2 | [Language models compared](02-llm-comparison.md) | Which open model, its licence and cost |
| 3 | [Agent architecture](03-agent-architecture.md) | How agents are run, framework, memory, search, monitoring |
| 4 | [The nine agents](04-agent-catalogue.md) | Task, input, output, tools and partners of each |
| 5 | [Agile workflow](05-agile-workflow.md) | The 14 steps from vision to sprint, and where people decide |
| 6 | [API and data model](06-api-and-data-model.md) | Tables, endpoints, answer shapes |
| 7 | [Integration and deployment](07-integration-and-deployment.md) | Settings, screens, local and cloud set-up, monitoring, quality |
| 8 | [Security and governance](08-security-and-governance.md) | Threats, rights, personal data, model register, EU AI Act |
| 9 | [Roadmap and decisions](09-roadmap.md) | Seven phases, and five decisions |

**Reading order.** Decision maker: this page, 9, then 2. Product Owner or analyst: 5, then 4. Developer: 1, 3, 6, 7. Security: 8, then 3.

## Words used

| Word | Meaning here |
|---|---|
| **LLM** | Large language model: the program that writes the text |
| **Open weights** | The model file can be downloaded and run on own servers |
| **Agent** | A role with a prompt, defined sources and a fixed form of answer |
| **Run** | One piece of work by one or more agents, started by a person |
| **Proposal** | An item that an agent suggests and that doesn't exist yet |
| **Token** | A piece of a word. Models read, write and charge by tokens |
| **RAG** | Search for relevant texts first, then give them to the model |
| **GPU** | The special processor a model needs to be fast |

## Keeping them right

Models, licences and prices change every few weeks. Check [page 2](02-llm-comparison.md) before each decision, and at least every three months. When a part is built, replace "proposed" by what exists, in the same pull request.

**Related:** [AI help today](../../docs/ai.md) · [ADR 0004, AI provider](../../docs/adr/0004-ai-provider-choice.md) · [Company isolation](../../docs/adr/0001-tenant-isolation.md) · [Agent hand-off](../../docs/agent-handoff.md) · [Development and deployment guides](../development-deployment/README.md)
