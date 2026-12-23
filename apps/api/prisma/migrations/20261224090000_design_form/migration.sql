-- F9.1 Design form (US-901 to US-904). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-903: the last answer of each outside link of an item. Only the address
-- and whether it answered are kept, never what it returned.
CREATE TABLE "link_checks" (
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "reason" TEXT,
    "status" INTEGER,
    "checked_by" UUID NOT NULL,
    "checked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "link_checks_pkey" PRIMARY KEY ("tenant_id", "item_id", "url")
);
ALTER TABLE "link_checks" ADD CONSTRAINT "link_checks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "link_checks" ADD CONSTRAINT "link_checks_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE link_checks ADD CONSTRAINT link_checks_url CHECK (char_length(url) <= 500);
ALTER TABLE link_checks ADD CONSTRAINT link_checks_reason CHECK (ok = (reason IS NULL));

ALTER TABLE link_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE link_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY link_checks_tenant_isolation ON link_checks
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

SELECT set_config('app.tenant_id', '', false);
