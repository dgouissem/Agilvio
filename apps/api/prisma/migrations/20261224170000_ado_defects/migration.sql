-- Release 4, F15.2 Defects on the Azure DevOps board (US-1505 to US-1507). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- A saved QA validation sends its defects as one sync job.
ALTER TABLE sync_jobs DROP CONSTRAINT sync_jobs_known_kind;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_kind
  CHECK (kind IN ('push_item', 'pull_changes', 'link_item', 'publish_github', 'publish_prompts', 'scan_code', 'push_tasks', 'push_defects'));

-- US-1505: the work item type defects become; null: defects are not sent.
-- Mappings saved before get Bug (the default fills existing rows, which an
-- UPDATE here could not reach through row-level security).
ALTER TABLE ado_project_mappings ADD COLUMN bug_type TEXT DEFAULT 'Bug';
ALTER TABLE ado_project_mappings ALTER COLUMN bug_type DROP DEFAULT;

-- US-1505 and US-1506: one row per defect of a test run (DEF-01) and its
-- Azure DevOps Bug. A defect taken out of the run keeps its row, marked
-- removed: the Bug is never deleted.
CREATE TABLE "ado_defects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "defect_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT,
    "case_key" TEXT,
    "story_id" UUID,
    "work_item_id" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "external_project" TEXT NOT NULL,
    "sent_hash" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,
    "removed_at" TIMESTAMPTZ(3),
    "ado_rev" INTEGER,
    "ado_state" TEXT,
    "ado_assignee" TEXT,
    "ado_changed_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "missing" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ado_defects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ado_defects_tenant_id_run_id_defect_key_key" ON "ado_defects"("tenant_id", "run_id", "defect_key");
CREATE INDEX "ado_defects_tenant_id_project_id_idx" ON "ado_defects"("tenant_id", "project_id");
ALTER TABLE "ado_defects" ADD CONSTRAINT "ado_defects_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_defects" ADD CONSTRAINT "ado_defects_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_defects" ADD CONSTRAINT "ado_defects_tenant_id_run_id_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE ado_defects ADD CONSTRAINT ado_defects_defect_key CHECK (defect_key ~ '^DEF-[0-9]{2,4}$');
ALTER TABLE ado_defects ADD CONSTRAINT ado_defects_url CHECK (url LIKE 'https://%');
ALTER TABLE ado_defects ADD CONSTRAINT ado_defects_severity CHECK (severity IS NULL OR severity IN ('critical', 'major', 'minor'));

ALTER TABLE ado_defects ENABLE ROW LEVEL SECURITY;
ALTER TABLE ado_defects FORCE ROW LEVEL SECURITY;
CREATE POLICY ado_defects_tenant_isolation ON ado_defects
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
-- Never deleted, like the other sync tables.
REVOKE DELETE ON ado_defects FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
