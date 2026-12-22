-- F7.1 GitHub connection and repository mapping (US-701, US-702). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-701 uses integration_connections (kind 'github', from PR 27): the company's
-- installation of the platform's GitHub App and the repositories it chose.
-- No secret per company: the App's key belongs to the platform.
-- One installation serves one company only (checked across companies, as the
-- index is not limited by row-level security).
CREATE UNIQUE INDEX integration_connections_github_installation_key
  ON integration_connections ((settings->>'installationId')) WHERE kind = 'github' AND status = 'active';

-- US-702: one home per project, a repository the company chose and a folder in it.
CREATE TABLE "github_project_mappings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "repository_id" BIGINT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "folder" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_project_mappings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "github_project_mappings_tenant_id_project_id_key" ON "github_project_mappings"("tenant_id", "project_id");
-- Two projects never write to the same folder.
CREATE UNIQUE INDEX "github_project_mappings_tenant_id_repository_id_folder_key" ON "github_project_mappings"("tenant_id", "repository_id", "folder");
ALTER TABLE "github_project_mappings" ADD CONSTRAINT "github_project_mappings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "github_project_mappings" ADD CONSTRAINT "github_project_mappings_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "github_project_mappings" ADD CONSTRAINT "github_project_mappings_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "integration_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A relative folder inside the repository: no leading or trailing slash, no "..".
ALTER TABLE github_project_mappings ADD CONSTRAINT github_project_mappings_folder_shape
  CHECK (folder ~ '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$' AND folder !~ '(^|/)\.\.?(/|$)' AND length(folder) <= 200);

ALTER TABLE github_project_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_project_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY github_project_mappings_tenant_isolation ON github_project_mappings
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

SELECT set_config('app.tenant_id', '', false);
