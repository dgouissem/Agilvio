-- F6.2 Sending approved items to Azure DevOps (US-604 to US-607). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-605 (spec v0.8 ExternalReference): the Azure DevOps work item an item
-- became. One per item and system, so sending again updates the same work
-- item instead of creating a second one.
CREATE TABLE "external_references" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "system" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "work_item_type" TEXT,
    "external_project" TEXT,
    "sent_version" INTEGER,
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_references_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "external_references_tenant_id_item_id_system_key" ON "external_references"("tenant_id", "item_id", "system");
CREATE UNIQUE INDEX "external_references_tenant_id_system_external_project_external_id_key" ON "external_references"("tenant_id", "system", "external_project", "external_id");
CREATE INDEX "external_references_tenant_id_project_id_idx" ON "external_references"("tenant_id", "project_id");

ALTER TABLE "external_references" ADD CONSTRAINT "external_references_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_references" ADD CONSTRAINT "external_references_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_references" ADD CONSTRAINT "external_references_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE external_references ADD CONSTRAINT external_references_known_system CHECK (system IN ('azure_devops', 'github'));
ALTER TABLE external_references ADD CONSTRAINT external_references_https_url CHECK (url LIKE 'https://%');

ALTER TABLE external_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_references FORCE ROW LEVEL SECURITY;
CREATE POLICY external_references_tenant_isolation ON external_references
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- A link is changed, never removed by the app: it is how a work item is found again.
REVOKE DELETE ON external_references FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
