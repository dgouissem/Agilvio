-- F7.3 Links to code (US-707, US-708). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- Looking for code links runs as a sync job per project (F6.4).
ALTER TABLE sync_jobs DROP CONSTRAINT sync_jobs_known_kind;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_kind
  CHECK (kind IN ('push_item', 'pull_changes', 'link_item', 'publish_github', 'publish_prompts', 'scan_code'));

-- US-707: the repositories, among those the company chose, that hold this project's code.
-- Their branches and pull requests are searched for item codes.
ALTER TABLE github_project_mappings
  ADD COLUMN code_repositories JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN code_scanned_at TIMESTAMPTZ(3);

-- US-707/US-708: a branch or pull request linked to an item, found by its code
-- (source 'auto') or added by a person (source 'manual'). A link a person removes
-- stays as a dismissed row, so the next search does not bring it back.
CREATE TABLE "code_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "repository_id" BIGINT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "number" INTEGER,
    "title" TEXT,
    "url" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "state_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dismissed_at" TIMESTAMPTZ(3),
    "dismissed_by" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_links_pkey" PRIMARY KEY ("id")
);

-- One row per item and pull request, or item and branch.
CREATE UNIQUE INDEX "code_links_pull_key" ON "code_links"("tenant_id", "item_id", "repository_id", "number") WHERE kind = 'pull';
CREATE UNIQUE INDEX "code_links_branch_key" ON "code_links"("tenant_id", "item_id", "repository_id", "branch") WHERE kind = 'branch';
CREATE INDEX "code_links_tenant_id_project_id_idx" ON "code_links"("tenant_id", "project_id");
ALTER TABLE "code_links" ADD CONSTRAINT "code_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "code_links" ADD CONSTRAINT "code_links_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "code_links" ADD CONSTRAINT "code_links_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE code_links ADD CONSTRAINT code_links_kind CHECK (kind IN ('pull', 'branch'));
ALTER TABLE code_links ADD CONSTRAINT code_links_number CHECK ((kind = 'pull') = (number IS NOT NULL));
ALTER TABLE code_links ADD CONSTRAINT code_links_state CHECK (
  (kind = 'pull' AND state IN ('open', 'merged', 'closed')) OR (kind = 'branch' AND state IN ('active', 'deleted')));
ALTER TABLE code_links ADD CONSTRAINT code_links_source CHECK (source IN ('auto', 'manual'));
ALTER TABLE code_links ADD CONSTRAINT code_links_url CHECK (url LIKE 'https://%');
ALTER TABLE code_links ADD CONSTRAINT code_links_dismissed CHECK ((dismissed_at IS NULL) = (dismissed_by IS NULL));

ALTER TABLE code_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE code_links FORCE ROW LEVEL SECURITY;
CREATE POLICY code_links_tenant_isolation ON code_links
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

SELECT set_config('app.tenant_id', '', false);
