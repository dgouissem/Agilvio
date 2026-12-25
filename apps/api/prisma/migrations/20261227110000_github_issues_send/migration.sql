-- Release 5, F20.2 Send to GitHub Issues and read back (US-2007). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- A pull request can also be linked because GitHub shows it on the item's issue.
ALTER TABLE code_links DROP CONSTRAINT code_links_source;
ALTER TABLE code_links ADD CONSTRAINT code_links_source CHECK (source IN ('auto', 'manual', 'issue'));

-- When a project without a home for its documents was last searched for code.
ALTER TABLE tool_project_mappings ADD COLUMN code_scanned_at TIMESTAMPTZ(3);
