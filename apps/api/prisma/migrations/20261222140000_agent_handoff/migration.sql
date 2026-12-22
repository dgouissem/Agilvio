-- F5.6 Agent hand-off (US-520, US-521). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-521: which project roles may use each hand-off mode. Release 2 has two
-- modes (decision Q6): export (download the package) and prepare (put it on
-- a new branch). Publishing, merging and deploying are not hand-off modes.
ALTER TABLE "tenant_settings" ADD COLUMN "handoff_roles" JSONB NOT NULL DEFAULT
  '{"export": ["tech_lead", "solution_architect", "developer", "qa_engineer", "product_owner", "business_analyst"], "prepare": ["tech_lead"]}';

-- US-520: one row per hand-off package given out (spec v0.8 AgentHandoff).
CREATE TABLE "agent_handoffs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "language" "Language" NOT NULL,
    "package_version" INTEGER NOT NULL,
    "sources" JSONB NOT NULL,
    "file_name" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "target" JSONB,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_handoffs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "agent_handoffs_tenant_id_project_id_item_id_created_at_idx" ON "agent_handoffs"("tenant_id", "project_id", "item_id", "created_at");

ALTER TABLE "agent_handoffs" ADD CONSTRAINT "agent_handoffs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_handoffs" ADD CONSTRAINT "agent_handoffs_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_handoffs" ADD CONSTRAINT "agent_handoffs_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE agent_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_handoffs FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_handoffs_tenant_isolation ON agent_handoffs
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE agent_handoffs ADD CONSTRAINT agent_handoffs_known_mode CHECK (mode IN ('export', 'prepare'));

-- A package is a record of what was handed out: never changed or removed.
REVOKE UPDATE, DELETE ON agent_handoffs FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
