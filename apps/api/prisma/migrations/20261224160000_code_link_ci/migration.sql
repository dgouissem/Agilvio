-- F14.2 Evidence from GitHub (release 4, US-1405, decision Q1 A).
-- A linked pull request keeps the CI result of its head commit, read from
-- GitHub checks by the code search; a new commit is read again.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

ALTER TABLE code_links ADD COLUMN ci_state TEXT;
ALTER TABLE code_links ADD COLUMN ci_sha TEXT;
ALTER TABLE code_links ADD COLUMN ci_checked_at TIMESTAMPTZ(3);
ALTER TABLE code_links ADD CONSTRAINT code_links_ci_state
  CHECK (ci_state IS NULL OR (kind = 'pull' AND ci_state IN ('passed', 'failed', 'running', 'none')));

SELECT set_config('app.tenant_id', '', false);
