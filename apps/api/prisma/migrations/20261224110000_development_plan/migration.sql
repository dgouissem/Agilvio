-- Release 3, F11.1 (US-1103): the company's Definition of Done and
-- environments lists, and its branch name pattern.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

ALTER TABLE tenant_lists DROP CONSTRAINT tenant_lists_known_key;
ALTER TABLE tenant_lists ADD CONSTRAINT tenant_lists_known_key
  CHECK (key IN ('strategic_goals', 'definition_of_ready', 'definition_of_done', 'environments'));

-- "{code}" stands for the story code, "*" for words in lowercase or digits.
ALTER TABLE tenant_settings ADD COLUMN branch_pattern TEXT NOT NULL DEFAULT 'feature/{code}-*';
ALTER TABLE tenant_settings ADD CONSTRAINT tenant_settings_branch_pattern_length
  CHECK (char_length(branch_pattern) BETWEEN 1 AND 100);

SELECT set_config('app.tenant_id', '', false);
