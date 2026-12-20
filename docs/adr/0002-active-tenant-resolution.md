# ADR 0002: How the active company is resolved and checked on each request

- Status: accepted (release 1)
- Date: 2026-12-20
- Spec: v0.8 sections 9.1 and 9.2, story US-104

## Context

A person can belong to several companies and switches between them
explicitly. A tenant ID sent by the browser must never be trusted on its own.

## Decision

1. The browser sends the company it wants in the `X-Tenant-Id` header.
2. `TenantGuard` checks, on the server, that the signed-in person has an
   **active** membership in an **active** company with that ID. Only then is
   the ID put in the request context.
3. Without the header: a person with exactly one company gets that company; a
   person with several gets `400 TENANT_REQUIRED`; a person with none gets
   `403 NO_TENANT`.
4. An unknown company and a company the person is not a member of get the
   same answer (`403 TENANT_FORBIDDEN`), so the API can't be used to discover
   which companies exist. A record of another company answers `404`, like a
   missing one.
5. The checked tenant and user IDs are set with `set_config(..., true)` at the
   start of each database transaction (`TenantDb`). They last for that
   transaction only, never for a pooled connection. A test runs parallel
   requests of two companies to make sure they never mix.
6. Switching company in the web app clears every cached piece of company data
   before loading the new company's, and drops late answers from the company
   the person left.

## Consequences

- Every company endpoint uses `@UseGuards(TenantGuard)` and `TenantDb.withTenant`.
- The membership check costs one indexed query per request; it can be cached
  per token later if measurements ask for it.
