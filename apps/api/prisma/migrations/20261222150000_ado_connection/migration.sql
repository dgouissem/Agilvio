-- F6.1 Azure DevOps connection and mapping (US-601 to US-603). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-601: one connection per company and kind (spec v0.8 IntegrationConnection).
-- The secret itself is in Key Vault; only its name is kept here.
CREATE TABLE "integration_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "secret_ref" TEXT,
    "last_tested_at" TIMESTAMPTZ(3),
    "last_test_ok" BOOLEAN,
    "last_test_message" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_connections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "integration_connections_tenant_id_kind_key" ON "integration_connections"("tenant_id", "kind");
CREATE UNIQUE INDEX "integration_connections_tenant_id_id_key" ON "integration_connections"("tenant_id", "id");
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE integration_connections ADD CONSTRAINT integration_connections_known_kind CHECK (kind IN ('azure_devops', 'github'));
ALTER TABLE integration_connections ADD CONSTRAINT integration_connections_known_status CHECK (status IN ('active', 'disconnected'));

ALTER TABLE integration_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY integration_connections_tenant_isolation ON integration_connections
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- A connection is switched off, never removed, so its history stays readable.
REVOKE DELETE ON integration_connections FROM dp_app;

-- US-602: where a platform project's items land in Azure DevOps.
CREATE TABLE "ado_project_mappings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "ado_project_id" TEXT NOT NULL,
    "ado_project_name" TEXT NOT NULL,
    "area_path" TEXT NOT NULL,
    "process" TEXT NOT NULL,
    "process_name" TEXT NOT NULL,
    "types" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ado_project_mappings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ado_project_mappings_tenant_id_project_id_key" ON "ado_project_mappings"("tenant_id", "project_id");
ALTER TABLE "ado_project_mappings" ADD CONSTRAINT "ado_project_mappings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_project_mappings" ADD CONSTRAINT "ado_project_mappings_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_project_mappings" ADD CONSTRAINT "ado_project_mappings_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "integration_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE ado_project_mappings ADD CONSTRAINT ado_project_mappings_known_process CHECK (process IN ('agile', 'scrum', 'custom'));

ALTER TABLE ado_project_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ado_project_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY ado_project_mappings_tenant_isolation ON ado_project_mappings
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

SELECT set_config('app.tenant_id', '', false);
