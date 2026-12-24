-- Release 3, F11.2 Tasks on the Azure DevOps board (US-1105 to US-1107). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- An approved development plan sends its tasks as one sync job per plan version.
ALTER TABLE sync_jobs DROP CONSTRAINT sync_jobs_known_kind;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_kind
  CHECK (kind IN ('push_item', 'pull_changes', 'link_item', 'publish_github', 'publish_prompts', 'scan_code', 'push_tasks'));

-- US-1105: the work item type tasks become; null: tasks are not sent.
-- Mappings saved before get Task (the default fills existing rows, which an
-- UPDATE here could not reach through row-level security); new ones say so.
ALTER TABLE ado_project_mappings ADD COLUMN task_type TEXT DEFAULT 'Task';
ALTER TABLE ado_project_mappings ALTER COLUMN task_type DROP DEFAULT;

-- US-1105 to US-1107: one row per task of a plan (TSK-01) and its Azure DevOps
-- work item. A task dropped by a newer approved plan keeps its row, marked
-- removed: the work item is never deleted.
CREATE TABLE "ado_tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "task_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "work_item_id" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "external_project" TEXT NOT NULL,
    "sent_version" INTEGER NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,
    "removed_at" TIMESTAMPTZ(3),
    "removed_how" TEXT,
    "ado_rev" INTEGER,
    "ado_state" TEXT,
    "ado_assignee" TEXT,
    "ado_remaining_work" DOUBLE PRECISION,
    "ado_changed_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "missing" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ado_tasks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ado_tasks_tenant_id_plan_id_task_key_key" ON "ado_tasks"("tenant_id", "plan_id", "task_key");
CREATE INDEX "ado_tasks_tenant_id_project_id_idx" ON "ado_tasks"("tenant_id", "project_id");
ALTER TABLE "ado_tasks" ADD CONSTRAINT "ado_tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_tasks" ADD CONSTRAINT "ado_tasks_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_tasks" ADD CONSTRAINT "ado_tasks_tenant_id_plan_id_fkey" FOREIGN KEY ("tenant_id", "plan_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE ado_tasks ADD CONSTRAINT ado_tasks_task_key CHECK (task_key ~ '^TSK-[0-9]{2,4}$');
ALTER TABLE ado_tasks ADD CONSTRAINT ado_tasks_url CHECK (url LIKE 'https://%');
ALTER TABLE ado_tasks ADD CONSTRAINT ado_tasks_removed CHECK (
  (removed_at IS NULL AND removed_how IS NULL) OR (removed_at IS NOT NULL AND removed_how IN ('state', 'tag')));

ALTER TABLE ado_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ado_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY ado_tasks_tenant_isolation ON ado_tasks
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
-- US-1107: never deleted, like the other sync tables.
REVOKE DELETE ON ado_tasks FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
