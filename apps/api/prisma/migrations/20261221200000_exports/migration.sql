-- F4.4 Markdown export (US-415 to US-417). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-416: a project may set the language its documents are exported in.
ALTER TABLE "projects" ADD COLUMN "language" "Language";

-- One row per export: what was exported, in which language, with which
-- template version (US-417), and the file itself, so it can be downloaded
-- again exactly as it was.
CREATE TABLE "exports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "item_id" UUID,
    "approved_only" BOOLEAN NOT NULL DEFAULT false,
    "language" "Language" NOT NULL,
    "template_version" INTEGER NOT NULL,
    "sources" JSONB NOT NULL,
    "file_name" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "exports_tenant_id_project_id_created_at_idx" ON "exports"("tenant_id", "project_id", "created_at");

ALTER TABLE "exports" ADD CONSTRAINT "exports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exports" ADD CONSTRAINT "exports_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exports" ADD CONSTRAINT "exports_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE exports FORCE ROW LEVEL SECURITY;
CREATE POLICY exports_tenant_isolation ON exports
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE exports ADD CONSTRAINT exports_known_scope CHECK (scope IN ('item', 'stage'));
ALTER TABLE exports ADD CONSTRAINT exports_item_scope CHECK ((scope = 'item') = (item_id IS NOT NULL));

-- An export is a record of what was handed out: never changed or removed.
REVOKE UPDATE, DELETE ON exports FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
