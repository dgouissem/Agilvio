-- F5.3 AI quality checks (US-510 to US-514). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-511: suggested acceptance criteria, dependencies and open questions are suggestions too.
ALTER TABLE ai_suggestions DROP CONSTRAINT ai_suggestions_known_kind;
ALTER TABLE ai_suggestions ADD CONSTRAINT ai_suggestions_known_kind CHECK (kind IN ('draft', 'improve', 'complete'));

-- US-510: what the AI quality review found on one version of an item. A
-- finding points to its field (null: the whole item) and stays open until a
-- person dismisses it with a reason, or a newer review replaces it.
CREATE TABLE "ai_findings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "ai_request_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "field" TEXT,
    "text" TEXT NOT NULL,
    "suggestion" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "dismiss_reason" TEXT,
    "dismissed_by_id" UUID,
    "dismissed_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_findings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_findings_tenant_id_item_id_status_idx" ON "ai_findings"("tenant_id", "item_id", "status");

ALTER TABLE "ai_findings" ADD CONSTRAINT "ai_findings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_findings" ADD CONSTRAINT "ai_findings_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_findings" ADD CONSTRAINT "ai_findings_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_findings" ADD CONSTRAINT "ai_findings_ai_request_id_fkey" FOREIGN KEY ("ai_request_id") REFERENCES "ai_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_findings" ADD CONSTRAINT "ai_findings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_findings" ADD CONSTRAINT "ai_findings_dismissed_by_id_fkey" FOREIGN KEY ("dismissed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE ai_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_findings FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_findings_tenant_isolation ON ai_findings
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE ai_findings ADD CONSTRAINT ai_findings_known_kind
  CHECK (kind IN ('missing', 'vague', 'contradictory', 'duplicate', 'glossary'));
ALTER TABLE ai_findings ADD CONSTRAINT ai_findings_known_status CHECK (status IN ('open', 'dismissed', 'replaced'));
ALTER TABLE ai_findings ADD CONSTRAINT ai_findings_dismissed_has_reason
  CHECK (status <> 'dismissed' OR (dismiss_reason IS NOT NULL AND length(trim(dismiss_reason)) > 0 AND dismissed_by_id IS NOT NULL));

-- Only an open finding can change, and only its status and dismissal.
CREATE FUNCTION app.check_ai_finding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'AI finding % is already closed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.project_id <> OLD.project_id OR NEW.item_id <> OLD.item_id
     OR NEW.ai_request_id <> OLD.ai_request_id OR NEW.version_number <> OLD.version_number OR NEW.kind <> OLD.kind
     OR NEW.field IS DISTINCT FROM OLD.field OR NEW.text <> OLD.text OR NEW.suggestion IS DISTINCT FROM OLD.suggestion
     OR NEW.created_by_id <> OLD.created_by_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'only the status of an AI finding can change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER ai_findings_close BEFORE UPDATE ON ai_findings FOR EACH ROW EXECUTE FUNCTION app.check_ai_finding();

REVOKE DELETE ON ai_findings FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
