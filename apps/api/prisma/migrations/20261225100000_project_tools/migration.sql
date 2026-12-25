-- Release 5, F18.1 Choose the tool (US-1801 to US-1803). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-1802: the tool a project sends its approved items to; null: none.
-- github_issues is not the same as the GitHub publishing of documents.
ALTER TABLE projects ADD COLUMN project_tool TEXT;
ALTER TABLE projects ADD CONSTRAINT projects_known_tool CHECK (project_tool IN ('azure_devops', 'jira', 'github_issues'));

-- US-1803: a project that is mapped already keeps sending to Azure DevOps.
-- Row-level security would hide every company's rows from this UPDATE, so it
-- is lifted for the table owner here only; the migration is one transaction.
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ado_project_mappings NO FORCE ROW LEVEL SECURITY;
UPDATE projects p SET project_tool = 'azure_devops'
  FROM ado_project_mappings m WHERE m.tenant_id = p.tenant_id AND m.project_id = p.id;
ALTER TABLE ado_project_mappings FORCE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;

-- The Azure DevOps tables become the tables of every tool. They are renamed,
-- not copied: every row, right and policy stays.
ALTER TABLE ado_project_mappings RENAME TO tool_project_mappings;
ALTER TABLE ado_tasks RENAME TO tool_tasks;
ALTER TABLE ado_defects RENAME TO tool_defects;
ALTER TABLE ado_proposals RENAME TO tool_proposals;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conrelid::regclass AS tbl, conname AS name FROM pg_constraint
           WHERE conrelid IN ('tool_project_mappings'::regclass, 'tool_tasks'::regclass, 'tool_defects'::regclass, 'tool_proposals'::regclass)
             AND conname LIKE 'ado\_%' LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.name, 'tool_' || substr(r.name, 5));
  END LOOP;
  FOR r IN SELECT indexname AS name FROM pg_indexes
           WHERE schemaname = current_schema()
             AND tablename IN ('tool_project_mappings', 'tool_tasks', 'tool_defects', 'tool_proposals') AND indexname LIKE 'ado\_%' LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', r.name, 'tool_' || substr(r.name, 5));
  END LOOP;
  FOR r IN SELECT polrelid::regclass AS tbl, polname AS name FROM pg_policy
           WHERE polrelid IN ('tool_project_mappings'::regclass, 'tool_tasks'::regclass, 'tool_defects'::regclass, 'tool_proposals'::regclass) LOOP
    EXECUTE format('ALTER POLICY %I ON %s RENAME TO %I', r.name, r.tbl, 'tool_' || substr(r.name, 5));
  END LOOP;
END $$;

-- Which tool each row is about. The default fills the rows there are; new
-- rows have to say it.
ALTER TABLE tool_project_mappings ADD COLUMN system TEXT NOT NULL DEFAULT 'azure_devops';
ALTER TABLE tool_project_mappings ALTER COLUMN system DROP DEFAULT;
ALTER TABLE tool_project_mappings ADD CONSTRAINT tool_project_mappings_known_system CHECK (system IN ('azure_devops', 'jira', 'github_issues'));
ALTER TABLE tool_tasks ADD COLUMN system TEXT NOT NULL DEFAULT 'azure_devops';
ALTER TABLE tool_tasks ALTER COLUMN system DROP DEFAULT;
ALTER TABLE tool_tasks ADD CONSTRAINT tool_tasks_known_system CHECK (system IN ('azure_devops', 'jira', 'github_issues'));
ALTER TABLE tool_defects ADD COLUMN system TEXT NOT NULL DEFAULT 'azure_devops';
ALTER TABLE tool_defects ALTER COLUMN system DROP DEFAULT;
ALTER TABLE tool_defects ADD CONSTRAINT tool_defects_known_system CHECK (system IN ('azure_devops', 'jira', 'github_issues'));
ALTER TABLE tool_proposals ADD COLUMN system TEXT NOT NULL DEFAULT 'azure_devops';
ALTER TABLE tool_proposals ALTER COLUMN system DROP DEFAULT;
ALTER TABLE tool_proposals ADD CONSTRAINT tool_proposals_known_system CHECK (system IN ('azure_devops', 'jira', 'github_issues'));

-- One of each per tool, so a project that changes tool keeps what it had.
DROP INDEX tool_project_mappings_tenant_id_project_id_key;
CREATE UNIQUE INDEX "tool_project_mappings_tenant_id_project_id_system_key" ON "tool_project_mappings"("tenant_id", "project_id", "system");
DROP INDEX tool_tasks_tenant_id_plan_id_task_key_key;
CREATE UNIQUE INDEX "tool_tasks_tenant_id_plan_id_task_key_system_key" ON "tool_tasks"("tenant_id", "plan_id", "task_key", "system");
DROP INDEX tool_defects_tenant_id_run_id_defect_key_key;
CREATE UNIQUE INDEX "tool_defects_tenant_id_run_id_defect_key_system_key" ON "tool_defects"("tenant_id", "run_id", "defect_key", "system");
DROP INDEX tool_proposals_one_open_per_item;
CREATE UNIQUE INDEX "tool_proposals_one_open_per_item" ON "tool_proposals"("tenant_id", "item_id", "system") WHERE status = 'open';

-- What a tool says about its tickets, whatever the tool.
ALTER TABLE tool_project_mappings RENAME COLUMN ado_project_id TO external_project_id;
ALTER TABLE tool_project_mappings RENAME COLUMN ado_project_name TO external_project_name;
ALTER TABLE tool_proposals RENAME COLUMN ado_rev TO board_rev;
ALTER TABLE external_references RENAME COLUMN ado_rev TO board_rev;
ALTER TABLE external_references RENAME COLUMN ado_state TO board_state;
ALTER TABLE external_references RENAME COLUMN ado_sprint TO board_sprint;
ALTER TABLE external_references RENAME COLUMN ado_assignee TO board_assignee;
ALTER TABLE external_references RENAME COLUMN ado_effort TO board_effort;
ALTER TABLE external_references RENAME COLUMN ado_remaining_work TO board_remaining_work;
ALTER TABLE external_references RENAME COLUMN ado_changed_at TO board_changed_at;
ALTER TABLE tool_tasks RENAME COLUMN ado_rev TO board_rev;
ALTER TABLE tool_tasks RENAME COLUMN ado_state TO board_state;
ALTER TABLE tool_tasks RENAME COLUMN ado_assignee TO board_assignee;
ALTER TABLE tool_tasks RENAME COLUMN ado_remaining_work TO board_remaining_work;
ALTER TABLE tool_tasks RENAME COLUMN ado_changed_at TO board_changed_at;
ALTER TABLE tool_defects RENAME COLUMN ado_rev TO board_rev;
ALTER TABLE tool_defects RENAME COLUMN ado_state TO board_state;
ALTER TABLE tool_defects RENAME COLUMN ado_assignee TO board_assignee;
ALTER TABLE tool_defects RENAME COLUMN ado_changed_at TO board_changed_at;

SELECT set_config('app.tenant_id', '', false);
