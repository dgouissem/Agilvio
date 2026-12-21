-- F5.1 AI provider choice and set-up (US-501 to US-504). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-503: AI is off for every company until a tenant admin switches it on,
-- after seeing the provider's data terms. ai_terms records which terms were
-- shown (provider, model and terms version) when it was switched on.
ALTER TABLE "tenant_settings" ADD COLUMN "ai_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "tenant_settings" ADD COLUMN "ai_terms" JSONB;

-- US-503: a tenant admin can keep AI out of one project while the company
-- has it on. AI works in a project only when both are on.
ALTER TABLE "projects" ADD COLUMN "ai_enabled" BOOLEAN NOT NULL DEFAULT true;

-- One row per AI request (spec v0.8 section 8, AIRequest). US-504 needs the
-- prompt version on each; F5.5 adds the monthly report and limit on top.
CREATE TABLE "ai_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID,
    "item_id" UUID,
    "user_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "prompt_id" TEXT NOT NULL,
    "prompt_version" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_eur" NUMERIC(12, 6) NOT NULL DEFAULT 0,
    "outcome" TEXT NOT NULL,
    "error_code" TEXT,
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_requests_tenant_id_created_at_idx" ON "ai_requests"("tenant_id", "created_at");

ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE ai_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_requests_tenant_isolation ON ai_requests
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_known_outcome CHECK (outcome IN ('ok', 'refused', 'truncated', 'failed'));

-- The log answers "who used AI on what": never changed or removed by the API.
REVOKE UPDATE, DELETE ON ai_requests FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
