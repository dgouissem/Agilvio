-- F7.2 GitHub publishing (US-703 to US-706). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- Publishing runs as sync jobs (F6.4): one item's approved version, or a project's AI files.
ALTER TABLE sync_jobs DROP CONSTRAINT sync_jobs_known_kind;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_kind
  CHECK (kind IN ('push_item', 'pull_changes', 'link_item', 'publish_github', 'publish_prompts'));

-- US-703/US-706: where an item's file is (external_project = repository,
-- external_id = path, url = the file on the project's branch) and how it got there.
ALTER TABLE external_references
  ADD COLUMN gh_method TEXT,
  ADD COLUMN gh_branch TEXT,
  ADD COLUMN gh_commit TEXT,
  ADD COLUMN gh_pull_number INTEGER,
  ADD COLUMN gh_pull_url TEXT,
  ADD COLUMN gh_pull_state TEXT;
ALTER TABLE external_references ADD CONSTRAINT external_references_gh_method CHECK (gh_method IS NULL OR gh_method IN ('pull_request', 'direct'));
ALTER TABLE external_references ADD CONSTRAINT external_references_gh_pull_url CHECK (gh_pull_url IS NULL OR gh_pull_url LIKE 'https://%');

-- US-705: the project also publishes the AI master prompts and coding-tool files.
ALTER TABLE github_project_mappings
  ADD COLUMN publish_prompts BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN prompts_commit TEXT,
  ADD COLUMN prompts_published_at TIMESTAMPTZ(3);

SELECT set_config('app.tenant_id', '', false);
