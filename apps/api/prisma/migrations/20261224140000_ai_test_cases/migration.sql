-- F13.4 AI help on the new forms (US-1309). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- Proposed test cases are a suggestion too; the person accepts them row by row.
ALTER TABLE ai_suggestions DROP CONSTRAINT ai_suggestions_known_kind;
ALTER TABLE ai_suggestions ADD CONSTRAINT ai_suggestions_known_kind CHECK (kind IN ('draft', 'improve', 'complete', 'translate', 'test_cases'));

SELECT set_config('app.tenant_id', '', false);
