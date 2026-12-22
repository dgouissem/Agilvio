-- F5.4 Translation (US-515). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- A translation is a suggestion too; its mode holds the target language.
ALTER TABLE ai_suggestions DROP CONSTRAINT ai_suggestions_known_kind;
ALTER TABLE ai_suggestions ADD CONSTRAINT ai_suggestions_known_kind CHECK (kind IN ('draft', 'improve', 'complete', 'translate'));

SELECT set_config('app.tenant_id', '', false);
