-- Row-level security for company-owned data (US-102, ADR 0001 and 0002).
--
-- The API sets two transaction-local settings at the start of every
-- transaction, never on a pooled connection:
--   app.tenant_id : the active company, resolved and checked on the server
--   app.user_id   : the signed-in person
-- A query on a company-owned table without app.tenant_id raises an error.
--
-- Hand-written: Prisma does not model policies. Every new company-owned table
-- must get the same treatment; test/rls-coverage.spec.ts fails the build if
-- a table with a tenant_id column has no forced RLS.

-- Make sure the group role exists (created by infra/postgres/init.sql locally).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dp_app') THEN
    CREATE ROLE dp_app NOLOGIN;
  END IF;
END $$;

CREATE SCHEMA app;
GRANT USAGE ON SCHEMA app TO dp_app;

-- Active company, or an error when none is set.
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v text := current_setting('app.tenant_id', true);
BEGIN
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION 'tenant context is not set'
      USING ERRCODE = 'insufficient_privilege',
            HINT = 'Run the query inside TenantDb.withTenant().';
  END IF;
  RETURN v::uuid;
END $$;

-- Active company or NULL, for the few policies that also work without one.
CREATE FUNCTION app.tenant_id_or_null() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE FUNCTION app.user_id_or_null() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO dp_app;

-- Table rights for the API role. Default privileges cover future tables
-- created by the migration owner.
GRANT USAGE ON SCHEMA public TO dp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dp_app;
-- Prisma's own bookkeeping table is not for the API.
REVOKE ALL ON TABLE "_prisma_migrations" FROM dp_app;

-- The API never creates or removes companies: only the set-up script does,
-- as the owner.
REVOKE INSERT, UPDATE, DELETE ON TABLE tenants FROM dp_app;
-- The API reads and writes users (sign-in binding) but never deletes them.
REVOKE DELETE ON TABLE users FROM dp_app;

-- ---------------------------------------------------------------------------
-- tenants: a person sees the active company and the companies they belong to.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

CREATE POLICY tenants_visible ON tenants FOR SELECT
  USING (
    id = app.tenant_id_or_null()
    OR EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = tenants.id
        AND m.user_id = app.user_id_or_null()
        AND m.status = 'active'
    )
  );
-- The owner (set-up script) may list and create companies, but not read
-- their content: every other table still needs the company's context.
CREATE POLICY tenants_owner_read ON tenants FOR SELECT TO dp_owner
  USING (true);
CREATE POLICY tenants_owner_insert ON tenants FOR INSERT TO dp_owner
  WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- tenant_memberships: rows of the active company, plus a person's own rows
-- in every company (needed to list "my companies" before one is chosen).
-- Writes always need the active company.
ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_memberships_read ON tenant_memberships FOR SELECT
  USING (
    tenant_id = app.tenant_id_or_null()
    OR user_id = app.user_id_or_null()
  );
CREATE POLICY tenant_memberships_insert ON tenant_memberships FOR INSERT
  WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_memberships_update ON tenant_memberships FOR UPDATE
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_memberships_delete ON tenant_memberships FOR DELETE
  USING (tenant_id = app.current_tenant_id());

-- ---------------------------------------------------------------------------
-- Plain company-owned tables: only the active company, for every command.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_settings', 'projects', 'project_memberships', 'audit_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = app.current_tenant_id()) '
      'WITH CHECK (tenant_id = app.current_tenant_id())',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- tenant_id never changes once written.
CREATE FUNCTION app.forbid_tenant_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'tenant_id of % can never change', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_settings', 'tenant_memberships', 'projects', 'project_memberships']
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change()',
      t || '_tenant_fixed', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Audit events are append-only, for every role including the owner.
REVOKE UPDATE, DELETE ON TABLE audit_events FROM dp_app;

CREATE FUNCTION app.forbid_audit_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit events can not be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION app.forbid_audit_change();
