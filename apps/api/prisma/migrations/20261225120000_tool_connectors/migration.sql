-- Release 5, F18.2 One way to send and read back (US-1804 to US-1808). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- Tools name their tickets differently: 1234 in Azure DevOps, MOB-12 in Jira.
ALTER TABLE tool_tasks ALTER COLUMN work_item_id TYPE TEXT USING work_item_id::text;
ALTER TABLE tool_tasks RENAME COLUMN work_item_id TO ticket_id;
ALTER TABLE tool_defects ALTER COLUMN work_item_id TYPE TEXT USING work_item_id::text;
ALTER TABLE tool_defects RENAME COLUMN work_item_id TO ticket_id;
ALTER TABLE tool_proposals RENAME COLUMN work_item_id TO ticket_id;
ALTER TABLE external_references RENAME COLUMN work_item_type TO ticket_type;

-- What tells two readings of a ticket apart: a revision number, or for tools
-- without one the moment of the last change in milliseconds.
ALTER TABLE external_references ALTER COLUMN board_rev TYPE DOUBLE PRECISION;
ALTER TABLE tool_tasks ALTER COLUMN board_rev TYPE DOUBLE PRECISION;
ALTER TABLE tool_defects ALTER COLUMN board_rev TYPE DOUBLE PRECISION;
ALTER TABLE tool_proposals ALTER COLUMN board_rev TYPE DOUBLE PRECISION;

-- US-1804: one mapping for every tool. Only Azure DevOps has areas and a process.
ALTER TABLE tool_project_mappings RENAME COLUMN area_path TO area;
ALTER TABLE tool_project_mappings ALTER COLUMN area DROP NOT NULL;
ALTER TABLE tool_project_mappings ALTER COLUMN process DROP NOT NULL;
ALTER TABLE tool_project_mappings ALTER COLUMN process_name DROP NOT NULL;
-- Per platform priority (1 to 4) the tool's own; null: the tool's 1 to 4 are the same.
ALTER TABLE tool_project_mappings ADD COLUMN priorities JSONB;

ALTER TABLE integration_connections DROP CONSTRAINT integration_connections_known_kind;
ALTER TABLE integration_connections ADD CONSTRAINT integration_connections_known_kind CHECK (kind IN ('azure_devops', 'jira', 'github_issues', 'github'));

ALTER TABLE external_references DROP CONSTRAINT external_references_known_system;
ALTER TABLE external_references ADD CONSTRAINT external_references_known_system CHECK (system IN ('azure_devops', 'jira', 'github_issues', 'github'));

-- US-1805: the tool a job was for, so the history keeps its name when the project changes tool.
ALTER TABLE sync_jobs ADD COLUMN tool TEXT;
ALTER TABLE sync_jobs ADD CONSTRAINT sync_jobs_known_tool CHECK (tool IN ('azure_devops', 'jira', 'github_issues'));
-- Row-level security would hide every company's rows from this UPDATE; the migration is one transaction.
ALTER TABLE sync_jobs NO FORCE ROW LEVEL SECURITY;
UPDATE sync_jobs SET tool = 'azure_devops'
 WHERE kind IN ('push_item', 'pull_changes', 'link_item', 'push_tasks', 'push_defects', 'tag_release');
ALTER TABLE sync_jobs FORCE ROW LEVEL SECURITY;

SELECT set_config('app.tenant_id', '', false);
