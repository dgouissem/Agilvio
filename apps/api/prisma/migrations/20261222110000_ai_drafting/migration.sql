-- F5.2 Drafting help (US-505 to US-509). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-509: the company's writing style for AI help: { tone, detail, glossary: [{ term, meaning }] }.
ALTER TABLE "tenant_settings" ADD COLUMN "ai_style" JSONB NOT NULL DEFAULT '{}';

-- US-508: what the AI proposed for an item, and what the person chose.
-- The AI never writes the item: the person applies what they accept through
-- their own draft save. A suggestion is open until decided; then it is kept
-- as it is, so it shows which choices people made.
CREATE TABLE "ai_suggestions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "ai_request_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "mode" TEXT,
    "version_number" INTEGER NOT NULL,
    "content_language" TEXT NOT NULL,
    "field_keys" TEXT[] NOT NULL,
    "original" JSONB NOT NULL DEFAULT '{}',
    "proposed" JSONB NOT NULL DEFAULT '{}',
    "open_questions" JSONB NOT NULL DEFAULT '[]',
    "sources" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'open',
    "accepted_fields" TEXT[] NOT NULL DEFAULT '{}',
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "applied" JSONB,
    "replaced_by_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_suggestions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_suggestions_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);

CREATE INDEX "ai_suggestions_tenant_id_item_id_created_by_id_status_idx" ON "ai_suggestions"("tenant_id", "item_id", "created_by_id", "status");

ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_ai_request_id_fkey" FOREIGN KEY ("ai_request_id") REFERENCES "ai_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_replaced_by_id_fkey" FOREIGN KEY ("tenant_id", "replaced_by_id") REFERENCES "ai_suggestions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE ai_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_suggestions FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_suggestions_tenant_isolation ON ai_suggestions
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE ai_suggestions ADD CONSTRAINT ai_suggestions_known_kind CHECK (kind IN ('draft', 'improve'));
ALTER TABLE ai_suggestions ADD CONSTRAINT ai_suggestions_known_status
  CHECK (status IN ('open', 'accepted', 'partly_accepted', 'rejected', 'replaced'));

-- Only an open suggestion can be decided, once; what it proposed never changes.
CREATE FUNCTION app.check_ai_suggestion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'AI suggestion % is already decided', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.project_id <> OLD.project_id OR NEW.item_id <> OLD.item_id
     OR NEW.ai_request_id <> OLD.ai_request_id OR NEW.kind <> OLD.kind OR NEW.mode IS DISTINCT FROM OLD.mode
     OR NEW.version_number <> OLD.version_number OR NEW.content_language <> OLD.content_language
     OR NEW.field_keys <> OLD.field_keys OR NEW.original <> OLD.original OR NEW.proposed <> OLD.proposed
     OR NEW.open_questions <> OLD.open_questions OR NEW.sources <> OLD.sources
     OR NEW.created_by_id <> OLD.created_by_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'only the decision of an AI suggestion can change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'open' THEN
    RAISE EXCEPTION 'a decision must close the AI suggestion' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER ai_suggestions_decide BEFORE UPDATE ON ai_suggestions FOR EACH ROW EXECUTE FUNCTION app.check_ai_suggestion();

-- Kept as a record of the choices people made (US-508).
REVOKE DELETE ON ai_suggestions FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
