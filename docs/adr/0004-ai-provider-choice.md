# ADR 0004: AI provider for the pilot

- Status: proposed (waiting for the blind test, US-501)
- Date: 2026-12-22
- Spec: v0.8 section 7; release 2 backlog decisions Q5 and Q7

## Context

Release 2 adds AI help: drafts, improvements, checks and translations, always
as suggestions a person accepts or rejects. Spec v0.8 asks for a provider
chosen on evidence: a blind test of two or three providers on about 20 pilot
items in English and French, compared on quality, cost per draft and EU data
terms. The platform must not depend on one vendor: the core talks to an
adapter, and replacing the provider must not change any workflow.

## What is already decided

1. The adapter (`apps/api/src/ai/provider.ts`) with three candidates behind
   it: a model hosted on Azure (Azure OpenAI), Mistral and Anthropic. The
   provider is a configuration setting (`AI_PROVIDER`), see `docs/ai.md`.
2. AI is off for every company until a tenant admin switches it on after
   reading the chosen provider's data terms.
3. Every request is logged as an AIRequest with its prompt version.
4. Test items: real pilot items with written consent and personal data
   removed (Q5). Until consent arrives, only items written for the test.
5. Cost: AI is included in the pilot up to a monthly limit per company,
   starting at EUR 50 (Q7, built in F5.5).

## Decision

To be written after the blind test:

| | Azure-hosted | Mistral | Anthropic |
| --- | --- | --- | --- |
| Model tested | | | |
| Overall score (English / French) | | | |
| Cost per draft (EUR) | | | |
| Where data is processed | | | |
| Retention and training terms | | | |

Chosen provider: _pending_. Reason: _pending_.

## Consequences

- The pilot's `AI_PROVIDER`, `AI_MODEL`, `AI_BASE_URL`, prices and data terms
  are set from this record; the key goes in Azure Key Vault.
- A later change of provider is a new ADR and a configuration change, plus a
  new `AI_DATA_TERMS_VERSION` so companies accept the new terms.
