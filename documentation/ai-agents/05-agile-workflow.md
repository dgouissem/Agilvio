# 5. From a business need to a planned backlog

How the 14 steps fit the platform's 12 stages, who works, and where people decide.

**On this page:** [Overview](#overview) · [The 14 steps](#the-14-steps) · [Example](#one-example-from-start-to-end) · [Ready and done](#definition-of-ready-and-definition-of-done) · [Prioritisation](#prioritisation-moscow-and-wsjf) · [Estimation and sprints](#estimation-and-sprint-planning) · [Traceability and change](#traceability-and-change-management)

## Overview

```mermaid
flowchart TB
  V[1. Vision and objectives] --> N[2. Needs and business requirements]
  N --> E[4. Epics and Features]
  E --> R[3. and 8. Requirements,<br/>functional specification]
  R --> S[5. and 6. User stories<br/>and acceptance criteria]
  R --> T[9. Technical specification]
  S --> Q[11. Test scenarios and cases]
  S --> PR[12. Prioritisation]
  T --> PR
  PR --> SP[7. and 13. Definition of Ready,<br/>estimation, sprint planning]
  SP --> B[(Backlog in Azure DevOps,<br/>Jira or GitHub)]
  D[10. Dependencies, risks, constraints] -.-> E & R & T & SP
  C[14. Traceability and change] -.-> E & R & S & T & Q
```

Note the order: in the platform, detailed requirements (steps 3 and 8) come **after** Epics and Features, in the functional specification of a Feature. This keeps them small and close to what will be built. The business request already holds first constraints and success measures.

## The 14 steps

"Gate" is where a person must decide. Every approval uses the company's own rules, and nobody approves their own work.

| # | Step | Where it lives | AI help today | Agent to add | Gate |
|---|---|---|---|---|---|
| 1 | Vision and objectives | Company's strategic goals; `problem`, `desired_outcome` | Draft, improve | None. **The vision comes from people** | Tenant admin sets the goals |
| 2 | Needs and business requirements | Stage 1, business request | Draft, complete, review | Business Analyst: questions for each affected group | Approval, stage 1 |
| 3 | Functional and non-functional requirements | Stage 4: `requirements`, `rules`, `nfrs` | Draft, complete, review | Business Analyst writes; Requirements Engineer checks each category | Approval, stage 4 |
| 4 | Epics and Features | Stages 2 and 3 | Draft **one** at a time | Product Owner proposes **several** | Pick, then approval of each |
| 5 | User stories | Stage 5 | Draft one at a time | User Story Generator | Pick, then approval |
| 6 | Acceptance criteria | `acceptance_criteria`: given, when, then | Complete | Acceptance Criteria, inside the story run | With the story |
| 7 | Definition of Ready, Definition of Done | Company lists; `ready_checklist`, `definition_of_done` | None | Scrum Assistant shows what is missing | A person ticks. A story can't be submitted while its list is incomplete |
| 8 | Functional specification | Stage 4 | Draft | Business Analyst, section by section | Approval, stage 4 |
| 9 | Technical specification | Stage 7 | Draft, complete | Architect, then Technical Specification | Approval, stage 7 |
| 10 | Dependencies, risks, constraints | Project records, item links, `risks` | Suggested as text | Architect and Product Owner propose; a person adds the record | A person creates it |
| 11 | Test scenarios and cases | Stage 9, test strategy | Propose cases | Quality Assurance | Pick, then approval |
| 12 | Prioritisation | `priority` 1 to 4; `must`, `should`, `could` on requirements | None | Product Owner advises | Product Owner sets it |
| 13 | Estimation and sprint planning | `story_points`, `size`, `iteration`; the sprint is in the team's tool | None | Scrum Assistant compares and proposes | The team decides |
| 14 | Traceability and change | Trace page, versions, Reopen | Compare with parent | Requirements Engineer explains the impact | Owner reopens, approvers approve again |

## One example from start to end

An invented bank wants customers to freeze a lost card themselves.

| Moment | What happens | Who |
|---|---|---|
| 1 | Writes the request: "We get many calls about lost cards." The AI asks: *how many calls a month? what is today's delay?* | Requester answers |
| 2 | Request approved. "Propose Epics" gives two. One is kept | Product Owner |
| 3 | Epic approved. "Propose Features" gives four: freeze, unfreeze, order a new card, notify. The critic remarks: *"notify" overlaps an existing Feature* | Product Owner keeps three |
| 4 | "Draft the specification" for *Freeze a card* writes requirements and rules. Open question: *what happens to payments already authorised?* | Business Analyst asks the card team |
| 5 | Specification approved. "Propose stories" gives five, with criteria. The run also says: *FR-06 (audit) is in no story* | Business Analyst edits two, rejects one, adds the audit story |
| 6 | Stories approved. Test cases and the technical specification follow | QA, Architect |
| 7 | "Prepare the sprint" with a capacity of 24 points: six stories fit; one waits because it depends on another | Team changes one and plans |

One criterion from step 5:

```gherkin
Given my card is active
When I choose "Freeze card" and confirm
Then new card payments are refused within 1 minute
And I see "Frozen" with the time
```

"Within 1 minute" is there because the approved specification says so. Without it, the agent must ask.

## Definition of Ready and Definition of Done

Both lists exist and each company can edit them.

| | Definition of Ready | Definition of Done |
|---|---|---|
| Question | Can the team start? | Is it finished? |
| On | The user story | The development plan |
| Default list | Clear benefit, testable criteria, known dependencies, design ready, estimated, fits a sprint | Code reviewed, unit tests pass, criteria met, documents updated, on the test system |
| **Code can check** (new) | Criteria complete, points filled, no open dependency | Test results, open defects, code links |
| **AI comments** | Are the criteria really testable? Is the benefit clear? | Nothing. Done is a fact, not an opinion |
| **People** | Tick each box | Tick each box |

## Prioritisation: MoSCoW and WSJF

Two methods for two questions:

- **MoSCoW** sorts what belongs in a release: Must, Should, Could, Won't (this time). It suits **requirements within a Feature**. The platform has the first three; "Won't" is the *Out of scope* list.
- **WSJF** (Weighted Shortest Job First) gives an order to **Features**: much value for little work comes first.

```text
WSJF = (user and business value + time criticality + risk reduction) ÷ job size
```

Each part gets 1, 2, 3, 5, 8, 13 or 20, compared with the other Features.

| Feature | Value | Time | Risk | Size | WSJF | Order |
|---|---|---|---|---|---|---|
| Freeze a card | 13 | 8 | 8 | 5 | 5.8 | 1 |
| Order a new card | 8 | 3 | 2 | 8 | 1.6 | 3 |
| Unfreeze | 5 | 5 | 1 | 3 | 3.7 | 2 |

| Who | Does what |
|---|---|
| AI | Suggests a score for each part, with a reason and its source |
| Person | Sets the scores |
| Code | Calculates and sorts. A language model must not do the sums |

**Today the AI may not suggest priorities.** That was a deliberate choice, so changing it is [decision 2](09-roadmap.md#decisions-needed). WSJF scores also need a place to be stored ([page 6](06-api-and-data-model.md#later-prioritisation-and-search)).

## Estimation and sprint planning

1. **Prepare.** The assistant lists the stories that are not ready, and why.
2. **Compare.** For each story it shows up to three similar approved ones with their points. It gives no number of its own.
3. **Estimate.** The team decides and types the points.
4. **Fill.** A person gives the capacity. Code takes ready stories by priority until it is full, and respects "depends on".
5. **Explain.** The AI describes the proposal in a few sentences: goal, risks, what was left out.
6. **Plan.** The team adjusts and plans the sprint in Azure DevOps, Jira or GitHub.

The platform does not know real speed or absences. A person must give the capacity, and the screen says so.

## Traceability and change management

**Traceability is calculated, not guessed.** The links exist: request, Epic, Feature, specification, story, criterion, test case, code. Code finds what is uncovered. The AI only explains it.

When an approved item gets a new approved version:

```mermaid
sequenceDiagram
  actor O as Owner
  participant P as Platform (code)
  participant RE as Requirements Engineer
  actor T as Owners below
  O->>P: reopen, change, approve again (version 3)
  P->>P: compare versions 2 and 3, field by field
  P->>P: follow the links to every item below
  O->>RE: "Show the impact"
  RE-->>O: per item: affected, maybe or no, with the sentence concerned
  O->>T: notify the owners of the chosen items
  T->>P: each decides: reopen, or note why not
```

No item below changes by itself, and "maybe" is an allowed answer. The person should prefer a false alarm to a missed effect: the page therefore lists **all** items below, the affected ones first.

**Next:** [6. API and data model](06-api-and-data-model.md)
