# 4. The nine agents

One card per agent. The first table shows who comes first: **build three, then see**.

**On this page:** [Overview](#overview) · [Shared rules](#rules-for-every-agent) · [Product Owner](#1-product-owner-agent) · [Business Analyst](#2-business-analyst-agent) · [Requirements Engineer](#3-requirements-engineer-agent) · [Software Architect](#4-software-architect-agent) · [Technical Specification](#5-technical-specification-agent) · [User Story Generator](#6-user-story-generator-agent) · [Acceptance Criteria](#7-acceptance-criteria-agent) · [Scrum Assistant](#8-agile-scrum-assistant-agent) · [Quality Assurance](#9-quality-assurance-agent) · [Interactions](#who-works-with-whom)

## Overview

| Agent | Stages | Built on what exists | New | Order |
|---|---|---|---|---|
| Product Owner | 1, 2, 3 | Drafting, completion | Epics from a request, Features from an Epic, ordering advice | Third |
| Business Analyst | 1, 3, 4 | Drafting | Specification written in sections, questions to ask people | Second |
| **Requirements Engineer** | All | Quality review, comparison with parent | The critic of every run, coverage and change impact | **First** |
| Software Architect | 7 | Drafting | Options, decisions, risks, dependencies | Third |
| Technical Specification | 7, 8 | Drafting | Components, interfaces, data, tasks | Third |
| **User Story Generator** | 5 | Drafting | Stories from a Feature | **First** |
| **Acceptance Criteria** | 3, 5 | Completion | Works inside the story run | **First** |
| Scrum Assistant | 5, 8 | None | Readiness, comparison of sizes, sprint proposal | Fourth |
| Quality Assurance | 9, 11 | Test cases, test run summary | Cases from criteria for a whole Feature, risk focus | Second |

An agent carries the name of a job but **does not replace the person with that job**. In the screens, name the action ("Propose stories"), not the agent. That avoids the idea that "the Product Owner agent decided".

## Rules for every agent

- **Reads:** only what the person who asks may view. Approved versions as a source; the open draft only as "the text to improve".
- **Gets always:** the house rules, the company's style and glossary, the stage's guide and field help, and the language of the item.
- **Answers:** in a fixed shape, with the codes of its sources and a list of open questions. If the material doesn't say something, it is a question, never an invention.
- **Never:** approves, submits, writes an item, chooses a person, invents a figure, or calls another agent.
- **Tools:** the read-only functions below, called by the runner.

| Tool | Gives | Exists as |
|---|---|---|
| `item_material` | An item's text, approved version | `AiService.itemMaterial` |
| `parents`, `related` | The items it derives from | `AiDraftingService.approvedParents`, `relatedMaterial` |
| `existing_children` | Children there already, to avoid copies | New, small |
| `form_checks` | The form's errors and warnings | `apps/api/src/forms/checks.ts` |
| `trace` | Links and uncovered criteria or requirements | `apps/api/src/trace/` |
| `records` | Risks, dependencies, decisions | `apps/api/src/records/` |
| `search_project` | Similar approved texts | New, phase 6 |

## 1. Product Owner agent

| | |
|---|---|
| **Responsible for** | Turning a business need into Epics and Features with a clear value and boundary. Advice on order |
| **Input** | Approved business request or Epic, company goals, existing Epics and Features |
| **Output** | Proposed Epics (objective, outcome, scope, success measures) or Features (description, user value, scope, rules, acceptance conditions); advice for MoSCoW and WSJF, with reasons |
| **Tools** | `item_material`, `parents`, `existing_children`, `records` |
| **Works with** | The Requirements Engineer criticises each proposal. Approved Features go to the Business Analyst and the User Story Generator |
| **Person who decides** | Product Owner; the company's approvers for the stage |
| **Watch for** | Invented benefits. Every amount must come from the source, or be a question |

## 2. Business Analyst agent

| | |
|---|---|
| **Responsible for** | Understanding the need and writing the functional specification |
| **Input** | Approved Features and their Epic and request |
| **Output** | Context, actors, numbered requirements, business rules with examples, data items, process, exceptions, permissions, use cases; **questions for named roles** ("ask Compliance: how long is this kept?") |
| **Tools** | `item_material`, `parents`, `related`, `records` |
| **Works with** | Writes in three groups (who and what, rules and data, exceptions and rights), so that each answer stays short. The Requirements Engineer checks them together |
| **Person who decides** | Business Analyst; Product Owner and Solution Architect approve by default |
| **Watch for** | A specification that looks complete. The number of open questions is a sign of quality, not of failure |

## 3. Requirements Engineer agent

The critic. It checks others' work and never rewrites it.

| | |
|---|---|
| **Responsible for** | Quality of requirements: clear, complete, consistent, testable, traceable. Non-functional requirements by category. Impact of changes |
| **Input** | Any proposal or item, with its sources; the platform's own coverage calculation |
| **Output** | Findings (kind, item, field, text, suggestion), as in `ai_findings` today; missing non-functional categories; for a change, the affected items and why |
| **Tools** | `item_material`, `parents`, `form_checks`, `trace` |
| **Works with** | Every writing agent, once per run |
| **Person who decides** | The author, who corrects or dismisses a finding with a reason |
| **Watch for** | Too many small findings: at most 3 per proposal, the most serious first. Trace gaps come from code, not from the model |

## 4. Software Architect agent

| | |
|---|---|
| **Responsible for** | The big technical choices: options, reasons, risks, dependencies, constraints |
| **Input** | Approved functional specification, non-functional requirements, earlier approved technical specifications and decisions |
| **Output** | For the technical specification: context, architecture, constraints, security, decisions with alternatives, risks with mitigation |
| **Tools** | `item_material`, `related`, `records`; `search_project` later |
| **Works with** | Goes before the Technical Specification agent, which must stay within its decisions |
| **Person who decides** | Solution Architect |
| **Watch for** | Fashionable technology. As in today's stage notes, it proposes only technologies the material names; others become a question. **It can't see the source code**, only documents |

## 5. Technical Specification agent

| | |
|---|---|
| **Responsible for** | The detail a developer needs, and the breakdown into tasks |
| **Input** | The architecture part above, approved requirements and stories |
| **Output** | Components and the requirements they cover, interfaces, data model, performance targets, observability; for the development plan: approach, tasks, feature flags |
| **Tools** | `item_material`, `related`, `trace` |
| **Works with** | After the Architect; the Requirements Engineer checks that each requirement has a component |
| **Person who decides** | Tech Lead |
| **Watch for** | Details that sound right but were never decided. Branch names and hours stay with the team |

## 6. User Story Generator agent

| | |
|---|---|
| **Responsible for** | Cutting a Feature into small stories that each bring value |
| **Input** | Approved Feature and functional specification, existing stories |
| **Output** | Up to 10 proposals: title, persona, need, benefit, description, the requirements covered, and one line "why this is a separate story"; the requirements **no** story covers |
| **Tools** | `item_material`, `parents`, `existing_children`, `trace` |
| **Works with** | Acceptance Criteria adds the criteria; Requirements Engineer criticises; one correction |
| **Person who decides** | Product Owner or Business Analyst, story by story |
| **Watch for** | Stories cut by technical layer ("build the table"). Persona and requirements must exist in the approved specification: code drops others |

## 7. Acceptance Criteria agent

| | |
|---|---|
| **Responsible for** | Testable criteria in Given / When / Then |
| **Input** | A story, the Feature's rules and exceptions |
| **Output** | 3 to 7 rows with `given`, `when`, `then`: the normal case, at least one refusal or error, limits from the rules |
| **Tools** | `item_material`, `parents`, `form_checks` |
| **Works with** | Inside the story run, or alone on one story ("Suggest criteria" today) |
| **Person who decides** | The story's owner. QA uses the approved criteria |
| **Watch for** | Vague results ("works correctly"). One behaviour per row |

## 8. Agile Scrum Assistant agent

| | |
|---|---|
| **Responsible for** | Preparing backlog refinement and sprint planning |
| **Input** | Approved stories, the company's Definition of Ready, dependencies, sizes, **the capacity a person types in** |
| **Output** | Per story, what is missing to be ready; similar earlier stories with their points; a proposed sprint content with reasons and warnings |
| **Tools** | `item_material`, `records`, `trace`; `search_project` later |
| **Works with** | Uses findings of the Requirements Engineer. The sprint itself stays in Azure DevOps or Jira |
| **Person who decides** | The whole team |
| **Watch for** | Estimates. Today the platform's rule is "estimates stay the team's". This agent shows comparisons and never fills in points ([decision 2](09-roadmap.md#decisions-needed)). Adding up and checking dependencies is code |

## 9. Quality Assurance agent

| | |
|---|---|
| **Responsible for** | Test scenarios and cases, coverage, reading test results |
| **Input** | Approved stories with criteria, non-functional requirements, technical specification; for a run, results and defects |
| **Output** | Test cases linked to a criterion (`US-0001/AC-2`), of kind functional, negative or edge; test focus by risk; summary of a run |
| **Tools** | `item_material`, `related`, `trace` |
| **Works with** | Uses the Acceptance Criteria agent's approved work. Reports criteria that can't be tested back as findings |
| **Person who decides** | QA Engineer, case by case |
| **Watch for** | It never writes a result, a defect state or "passed" |

## Who works with whom

```mermaid
flowchart TB
  BR[Business request] --> PO[Product Owner]
  PO -->|Epics, Features| H1{{People<br/>approve}}
  H1 --> BA[Business Analyst]
  BA -->|functional specification| H2{{People<br/>approve}}
  H2 --> US[User Story Generator]
  US --> AC[Acceptance Criteria]
  AC -->|stories| H3{{People<br/>approve}}
  H2 --> SA[Software Architect]
  SA --> TS[Technical Specification]
  TS -->|technical specification, tasks| H4{{People<br/>approve}}
  H3 --> QA[Quality Assurance]
  H3 --> SM[Scrum Assistant]
  H4 --> SM
  QA -->|test strategy| H5{{People<br/>approve}}
  RE[Requirements Engineer<br/>critic in every run] -.-> PO & BA & US & AC & SA & TS & QA
```

**Next:** [5. The Agile workflow](05-agile-workflow.md)
