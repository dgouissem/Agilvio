# 9. Roadmap and decisions

**On this page:** [Decisions needed](#decisions-needed) · [Phases](#phases) · [Details](#phase-by-phase) · [First version](#the-smallest-useful-version) · [Risks](#risks)

## Decisions needed

Five questions. Each has a recommended answer. Reply for example "1A, 2A, 3A, 4A, 5A".

### 1. Where does the AI model run at first?

*Everyday example: take a taxi, or buy a car.*

- **A. Rent open models from OVHcloud in the EU (recommended).** About a cent or two per draft. Text of the items goes to OVHcloud.
- **B. Own GPU server.** About EUR 2,000 a month, also when nobody works. No text leaves your servers.
- **C. Stay with Anthropic, Azure OpenAI or Mistral only.** Works today, but the models are not open.

*In the project:* a "Draft with AI" click sends the Feature's text to a server in the EU. With A it is OVHcloud's, with B your own. You can go from A to B later by changing settings.

### 2. May the AI give advice on priorities and estimates?

Today it may not. MoSCoW, WSJF and sprint planning, which you asked for, need at least advice.

*Everyday example: a satnav suggests a route; you still hold the wheel.*

- **A. Yes, as advice with reasons, never filled in (recommended).** For story points it only shows similar earlier stories.
- **B. No.** People do it without AI. The calculation of WSJF can still be built.

### 3. Our own small runner, or the LangGraph.js framework?

A *runner* is the program that starts the steps of a run in the right order.

*Everyday example: a checklist on paper, or a project planning tool. For six fixed steps, the checklist is enough.*

- **A. Own runner (recommended).** Fits the company isolation that exists, with no new dependency. We maintain it.
- **B. LangGraph.js.** More functions and a large community, but its storage needs extra protection.

### 4. What do we build first?

- **A. Only "Feature to stories", with criteria and a critic (recommended).** Three agents. Useful soon, and it proves the whole design.
- **B. All three splits at once:** request to Epics, Epic to Features, Feature to stories. More value, later.
- **C. All nine agents.** Long, before anyone knows whether people accept the proposals.

### 5. Which models join the blind test?

The test exists and takes up to five candidates.

- **A. Qwen3.8-27B, Gemma 4 and DeepSeek-V4.1-Flash, against Mistral and Anthropic (recommended).** On the 20 invented items now, on real ones when a pilot company agrees in writing. OVHcloud has only the 26B version of Gemma 4, so that one is tested.
- **B. Only the three planned before:** Azure OpenAI, Mistral, Anthropic.

## Phases

```mermaid
flowchart LR
  P1[1. Assessment<br/>done with these pages] --> P2[2. Model choice<br/>and proof of concept]
  P2 --> P3[3. Runner and<br/>first three agents]
  P3 --> P4[4. Whole Agile<br/>workflow]
  P3 --> P5[5. Integration<br/>in all screens]
  P4 --> P6[6. Evaluation<br/>and optimisation]
  P5 --> P6
  P6 --> P7[7. Production]
```

| Phase | Result | Size | Needs from you |
|---|---|---|---|
| 1. Assessment | These documents | Done | Answers to the five decisions |
| 2. Model choice and proof | Open models work in the platform; ADR 0004 decided | Small: 6 stories | OVHcloud, Mistral and Anthropic keys; 2 or 3 testers for a few hours |
| 3. Runner and first agents | "Propose stories" on a Feature | Large: 10 stories | Try it on an example |
| 4. Workflow | Other splits, specification, tests, readiness | Large: 10 stories | Review of prompts per stage |
| 5. Integration | All screens, 22 languages, reports, export | Medium: 6 stories | Screen review |
| 6. Evaluation | Measured quality, load, search if needed | Medium: 6 stories | A pilot company's consent |
| 7. Production | Switched on for one company, then others | Small: 5 stories | Contract, lawyer, go-ahead |

The story counts are first estimates. As with releases 1 to 5, each phase gets a backlog you agree to first. Phases 4 and 5 can overlap.

## Phase by phase

### Phase 2: model choice and proof of concept

1. Provider `openai-compatible`, with its label (G5)
2. Fixed answer shape in the request, thinking on or off, clear message and one retry for a cut-off answer (G4, G7, G8)
3. Two model levels and internal prices (G6, G14)
4. Neutralise `</material>` (G13)
5. Automatic measure with invented chains (G9)
6. Blind test, load test with 5 users, decision in ADR 0004

**Useful alone:** today's help gets more reliable even if the project stops here.
**Go on if** 99 % of answers are readable and testers rate the best open model no more than half a point (of 5) below the best other one.

### Phase 3: runner and first three agents

1. Tables with isolation, export and deletion
2. Worker, limits, cancel, continue after a crash
3. Agent definitions and read-only tools
4. User Story Generator, Acceptance Criteria, Requirements Engineer as critic
5. Endpoints and the creation of drafts in the items module
6. Proposals page, progress, notification
7. Reasons for rejection (G12), message when sources are left out (G11)

**Go on if** people accept at least 40 % of the proposals, with or without edits, on ten Features.

### Phase 4: the Agile workflow

Product Owner (Epics, Features), Business Analyst (specification in sections, questions), Architect and Technical Specification, Quality Assurance for a whole Feature, change impact, Scrum Assistant, and MoSCoW and WSJF if decision 2 is A. **In this order**, each one released alone.

### Phase 5: application integration

AI usage by agent, switches per kind of run, origin shown on items and exports, help texts, all 22 languages, accessibility check, link to the sprint tools.

### Phase 6: testing, evaluation and optimisation

Real items with consent, injection tests, load, prompt improvements from rejection reasons. Search with pgvector **only if** people report missed duplicates or decisions.

### Phase 7: production

Checklist of [page 8](08-security-and-governance.md#before-release), alerts, a guide for users, one company for four weeks, then the others. Step B (own GPU) only when a customer needs it.

## The smallest useful version

**Phases 2 and 3.** A Product Owner opens an approved Feature, presses "Propose stories", and a minute or two later chooses among checked proposals with criteria. If this isn't used, more agents won't help.

**Reused by everything after it:** provider, runner, tables, critic, proposals page, quality measure. A later agent is a definition, a prompt, a schema and its examples.

## Risks

| Risk | Sign | Answer |
|---|---|---|
| Open models are weaker in French | Blind test | Gemma 4 or Mistral; a stronger model for writing only |
| Too many proposals nobody reads | Low acceptance | Fewer, better ones; at most 5 |
| Proposals accepted without reading | Accepted in seconds, many changes requested later | Reviewers see "drafted with AI" |
| The rented model is withdrawn | Provider's notice | Quality measure makes a change a matter of days |
| Work on agents before the pilot starts | | Phase 2 first. It helps in any case |

**Back to:** [Overview](README.md)
