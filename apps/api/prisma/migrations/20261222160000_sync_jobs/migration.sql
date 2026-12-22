-- F6.4 Reliability and monitoring (US-611 to US-613). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-611: every sync runs as a background job (spec v0.8 SyncJob), safe to
-- retry. The dedupe key names what the job does (for example "push item X
-- version 3"): while one such job is waiting or running, asking again
-- returns it instead of starting a second one.
CREATE TABLE "sync_jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID,
    "kind" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 6,
    "next_run_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "result" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "resolved_by" UUID,
    "resolution_note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sync_jobs_tenant_id_status_next_run_at_idx" ON "sync_jobs"("tenant_id", "status", "next_run_at");
CREATE INDEX "sync_jobs_tenant_id_project_id_created_at_idx" ON "sync_jobs"("tenant_id", "project_id", "created_at");
CREATE UNIQUE INDEX "sync_jobs_one_active_per_key" ON "sync_jobs"("tenant_id", "dedupe_key") WHERE status IN ('queued', 'running');

ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_kind CHECK (kind IN ('push_item', 'pull_changes', 'link_item'));
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_status CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'resolved'));
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_resolved_has_note CHECK (status <> 'resolved' OR (resolution_note IS NOT NULL AND resolved_by IS NOT NULL));

ALTER TABLE sync_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_jobs_tenant_isolation ON sync_jobs
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- The job history is what shows a failure and how it was fixed: kept.
REVOKE DELETE ON sync_jobs FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
