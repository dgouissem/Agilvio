-- US-407: risks, dependencies and decisions as shared records of a project,
-- linked to the items they affect. Hand-written (see PR 13).

-- Foreign keys to RLS tables are checked by queries that row-level security
-- also filters. The new tables are empty, so any company context will do.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

CREATE TABLE "project_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "owner_id" UUID,
    "likelihood" TEXT,
    "impact" TEXT,
    "mitigation" TEXT,
    "due_date" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_records_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "record_links" (
    "tenant_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "linked_by" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_links_pkey" PRIMARY KEY ("record_id", "item_id")
);

CREATE UNIQUE INDEX "project_records_tenant_id_id_key" ON "project_records"("tenant_id", "id");
CREATE UNIQUE INDEX "project_records_tenant_id_code_key" ON "project_records"("tenant_id", "code");
CREATE INDEX "project_records_tenant_id_project_id_kind_idx" ON "project_records"("tenant_id", "project_id", "kind");
CREATE INDEX "record_links_tenant_id_item_id_idx" ON "record_links"("tenant_id", "item_id");

ALTER TABLE "project_records" ADD CONSTRAINT "project_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "project_records" ADD CONSTRAINT "project_records_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "record_links" ADD CONSTRAINT "record_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "record_links" ADD CONSTRAINT "record_links_tenant_id_record_id_fkey" FOREIGN KEY ("tenant_id", "record_id") REFERENCES "project_records"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "record_links" ADD CONSTRAINT "record_links_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_records', 'record_links']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = app.current_tenant_id()) '
      'WITH CHECK (tenant_id = app.current_tenant_id())',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

CREATE TRIGGER project_records_tenant_fixed BEFORE UPDATE ON project_records
  FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change();

ALTER TABLE project_records ADD CONSTRAINT project_records_known_kind
  CHECK (kind IN ('risk', 'dependency', 'decision'));
ALTER TABLE project_records ADD CONSTRAINT project_records_known_status
  CHECK (status IN ('open', 'closed'));
ALTER TABLE project_records ADD CONSTRAINT project_records_title_length
  CHECK (char_length(btrim(title)) BETWEEN 1 AND 160);
ALTER TABLE project_records ADD CONSTRAINT project_records_levels
  CHECK (coalesce(likelihood, 'low') IN ('low', 'medium', 'high') AND coalesce(impact, 'low') IN ('low', 'medium', 'high'));
-- Likelihood, impact and mitigation describe risks only.
ALTER TABLE project_records ADD CONSTRAINT project_records_risk_fields
  CHECK (kind = 'risk' OR (likelihood IS NULL AND impact IS NULL AND mitigation IS NULL));

-- A link joins a record and an item of the same project.
CREATE FUNCTION app.check_record_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT project_id FROM project_records WHERE id = NEW.record_id)
     IS DISTINCT FROM (SELECT project_id FROM items WHERE id = NEW.item_id) THEN
    RAISE EXCEPTION 'record and item belong to different projects' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER record_links_same_project BEFORE INSERT OR UPDATE ON record_links
  FOR EACH ROW EXECUTE FUNCTION app.check_record_link();

-- Records stay on record: they are closed, never deleted. Links can be removed.
REVOKE DELETE ON project_records FROM dp_app;
REVOKE UPDATE ON record_links FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
