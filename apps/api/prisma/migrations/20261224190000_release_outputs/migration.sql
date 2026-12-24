-- Release 4, F16.2 Release outputs (US-1605 to US-1607). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-1607: an approved release tags its items' work items in Azure DevOps.
ALTER TABLE sync_jobs DROP CONSTRAINT sync_jobs_known_kind;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_kind
  CHECK (kind IN ('push_item', 'pull_changes', 'link_item', 'publish_github', 'publish_prompts', 'scan_code', 'push_tasks', 'push_defects', 'tag_release'));

-- US-1606: the draft GitHub release an approved release made, so a retry finds it.
ALTER TABLE external_references ADD COLUMN gh_release_id BIGINT;
ALTER TABLE external_references ADD COLUMN gh_release_url TEXT;
ALTER TABLE external_references ADD COLUMN gh_release_tag TEXT;

-- US-1607: which approved release each item went out in. Written once, at
-- the release's approval; never changed or deleted.
CREATE TABLE "item_releases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "release_version" INTEGER NOT NULL,
    "release_name" TEXT NOT NULL,
    "released_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_releases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "item_releases_tenant_id_item_id_release_id_key" ON "item_releases"("tenant_id", "item_id", "release_id");
CREATE INDEX "item_releases_tenant_id_project_id_idx" ON "item_releases"("tenant_id", "project_id");
CREATE INDEX "item_releases_tenant_id_release_id_idx" ON "item_releases"("tenant_id", "release_id");
ALTER TABLE "item_releases" ADD CONSTRAINT "item_releases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "item_releases" ADD CONSTRAINT "item_releases_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "item_releases" ADD CONSTRAINT "item_releases_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "item_releases" ADD CONSTRAINT "item_releases_tenant_id_release_id_fkey" FOREIGN KEY ("tenant_id", "release_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE item_releases ADD CONSTRAINT item_releases_name_length CHECK (char_length(release_name) BETWEEN 1 AND 100);

ALTER TABLE item_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY item_releases_tenant_isolation ON item_releases
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
REVOKE UPDATE, DELETE ON item_releases FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
