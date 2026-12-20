# ADR 0001: Tenant isolation with one shared schema and row-level security

- Status: accepted (release 1)
- Date: 2026-12-20
- Spec: v0.8 sections 9.1 and 12.3

## Context

The platform is multi-tenant from the first release: several companies share
one installation and must never see each other's data. Isolation is cheap to
build in now and costly to retrofit (design decision 2).

## Decision

1. One PostgreSQL database and one schema. Every company-owned table has a
   `tenant_id` column that never changes (a trigger refuses changes).
2. PostgreSQL row-level security (RLS) is enabled **and forced** on every
   company-owned table. Policies compare `tenant_id` with
   `app.current_tenant_id()`, which raises an error when no company is set.
   A forgotten tenant filter therefore fails loudly instead of leaking.
3. The API connects as `dp_api`, a member of `dp_app`: not the owner, not a
   superuser, no `BYPASSRLS`. Migrations and the pilot set-up script run as
   `dp_owner`, which is also subject to forced RLS.
4. Unique keys and foreign keys between company-owned tables include
   `tenant_id` (for example `project_memberships (tenant_id, project_id)`
   references `projects (tenant_id, id)`), so a record can never point at
   another company's record.
5. Global tables are the exception and are listed with a reason in
   `apps/api/test/rls-coverage.spec.ts`: `tenants` (RLS on its own id, plus
   membership) and `users` (a person can belong to several companies).
6. Automated tests try to cross companies through the database and the HTTP
   API, and run in CI on every pull request (US-103). A coverage test fails
   the build when a new table has a `tenant_id` but no forced RLS, or has
   neither a `tenant_id` nor a documented reason to be global.

## Path to stronger isolation later

If a customer needs it, a company can move to its own schema or database
without code changes in the modules: the application already passes the
tenant to one place (`TenantDb`), which can pick a connection per tenant.
Steps: copy the tenant's rows with the same IDs, point its connection, keep
the RLS policies as a second wall.

## Consequences

- Every new company-owned table needs a hand-written RLS migration; the
  coverage test enforces it.
- Queries must run inside `TenantDb.withTenant()`; running outside it fails.
- Files, caches, queues, exports and jobs must also carry the tenant; their
  isolation tests are added with the Features that introduce them
  (attachments F2.2, notifications F3.4, exports F4.4).
