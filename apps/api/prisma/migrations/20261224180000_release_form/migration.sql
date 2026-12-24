-- Release 4, F16.1 (US-1603): the company's go-live checklist, used by the release form.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

ALTER TABLE tenant_lists DROP CONSTRAINT tenant_lists_known_key;
ALTER TABLE tenant_lists ADD CONSTRAINT tenant_lists_known_key
  CHECK (key IN ('strategic_goals', 'definition_of_ready', 'definition_of_done', 'environments', 'go_live_checklist'));

SELECT set_config('app.tenant_id', '', false);
