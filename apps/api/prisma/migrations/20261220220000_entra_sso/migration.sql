-- CreateTable
CREATE TABLE "sso_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'entra',
    "idp_alias" TEXT NOT NULL,
    "directory_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sso_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sso_domains" (
    "domain" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,

    CONSTRAINT "sso_domains_pkey" PRIMARY KEY ("domain")
);

-- CreateIndex
CREATE UNIQUE INDEX "sso_connections_tenant_id_key" ON "sso_connections"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sso_connections_idp_alias_key" ON "sso_connections"("idp_alias");

-- CreateIndex
CREATE UNIQUE INDEX "sso_connections_tenant_id_id_key" ON "sso_connections"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "sso_connections" ADD CONSTRAINT "sso_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_domains" ADD CONSTRAINT "sso_domains_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_domains" ADD CONSTRAINT "sso_domains_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "sso_connections"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written: row-level security and the two lookups that must work
-- before a company is known (US-107).

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sso_connections', 'sso_domains']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = app.current_tenant_id()) '
      'WITH CHECK (tenant_id = app.current_tenant_id())',
      t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change()',
      t || '_tenant_fixed', t);
  END LOOP;
END $$;

ALTER TABLE sso_domains ADD CONSTRAINT sso_domains_lowercase
  CHECK (domain = lower(domain) AND domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$');

-- The two functions below run as the owner (SECURITY DEFINER) so they can
-- look across companies before anyone is signed in. They return as little as
-- possible: an alias, or yes/no. The owner may read these two tables.
CREATE POLICY sso_connections_owner_read ON sso_connections FOR SELECT TO dp_owner USING (true);
CREATE POLICY sso_domains_owner_read ON sso_domains FOR SELECT TO dp_owner USING (true);

-- Which identity provider handles an email domain, for the sign-in screen.
CREATE FUNCTION app.sso_alias_for_domain(p_domain text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.idp_alias
  FROM sso_domains d JOIN sso_connections c ON c.id = d.connection_id
  WHERE d.domain = lower(p_domain) AND c.enabled
$$;

-- The company whose identity provider this is, if the email domain is one of
-- its domains; otherwise NULL. Refuses a directory that signs people in with
-- someone else's email domain.
CREATE FUNCTION app.sso_tenant_for(p_alias text, p_domain text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id
  FROM sso_domains d JOIN sso_connections c ON c.id = d.connection_id
  WHERE c.idp_alias = p_alias AND d.domain = lower(p_domain) AND c.enabled
$$;

REVOKE ALL ON FUNCTION app.sso_alias_for_domain(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sso_tenant_for(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sso_alias_for_domain(text) TO dp_app;
GRANT EXECUTE ON FUNCTION app.sso_tenant_for(text, text) TO dp_app;
