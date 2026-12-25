-- Release 5, F20.1 Allow and map GitHub Issues (US-2002). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- The board a project's tickets are also placed on: a GitHub project of the
-- organisation, by its number, with its title to show. Null: no board is used.
ALTER TABLE tool_project_mappings ADD COLUMN board TEXT;
ALTER TABLE tool_project_mappings ADD COLUMN board_name TEXT;
