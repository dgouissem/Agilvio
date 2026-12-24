-- F17.1 Approvals and roles for stages 10 to 12 (release 4, US-1701, US-1702).
-- Adds the three last stage keys and their default approval rules (decision Q5).
-- Published rule sets never change: a company's next draft gets the new
-- stages added, and they apply once a tenant admin publishes it.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

ALTER TABLE items DROP CONSTRAINT items_known_stage;
ALTER TABLE items ADD CONSTRAINT items_known_stage
  CHECK (stage IN ('business_request', 'epic', 'feature', 'functional_spec', 'user_story',
    'ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy',
    'implementation', 'qa_validation', 'acceptance_release'));
ALTER TABLE approval_stage_rules DROP CONSTRAINT approval_stage_rules_known_stage;
ALTER TABLE approval_stage_rules ADD CONSTRAINT approval_stage_rules_known_stage
  CHECK (stage IN ('business_request', 'epic', 'feature', 'functional_spec', 'user_story',
    'ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy',
    'implementation', 'qa_validation', 'acceptance_release'));
ALTER TABLE approval_steps DROP CONSTRAINT approval_steps_known_stage;
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_known_stage
  CHECK (stage IN ('business_request', 'epic', 'feature', 'functional_spec', 'user_story',
    'ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy',
    'implementation', 'qa_validation', 'acceptance_release'));

-- Publishing still needs every stage, now twelve. Rule sets published before
-- release 4 keep their stages (they never change).
CREATE OR REPLACE FUNCTION app.check_rule_set_publish() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  missing text;
BEGIN
  IF OLD.status = 'published' THEN
    RAISE EXCEPTION 'published approval rules can not be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'published' THEN
    SELECT string_agg(s, ', ') INTO missing
      FROM unnest(ARRAY['business_request', 'epic', 'feature', 'functional_spec', 'user_story',
        'ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy',
    'implementation', 'qa_validation', 'acceptance_release']) AS s
      WHERE NOT EXISTS (SELECT 1 FROM approval_steps st WHERE st.rule_set_id = NEW.id AND st.stage = s);
    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'every stage needs at least one approver; missing: %', missing
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- The default template with stages 10 to 12 (release 4 decision Q5 A). Authors never
-- approve their own work, so a stand-in role covers the author's own role.
CREATE OR REPLACE FUNCTION app.add_default_approval_rules(p_tenant uuid, p_rule_set uuid, p_stage text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO approval_stage_rules (tenant_id, rule_set_id, stage)
    SELECT p_tenant, p_rule_set, s
    FROM unnest(ARRAY['business_request', 'epic', 'feature', 'functional_spec', 'user_story',
      'ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy',
    'implementation', 'qa_validation', 'acceptance_release']) AS s
    WHERE p_stage IS NULL OR s = p_stage;
  INSERT INTO approval_steps (id, tenant_id, rule_set_id, stage, position, role, min_count, after_previous, stand_in_role)
    SELECT gen_random_uuid(), p_tenant, p_rule_set, d.stage, d.position, d.role, 1, false, d.stand_in
    FROM (VALUES
      ('business_request', 1, 'product_owner', 'sponsor'),
      -- Stage 2: the tenant admin chooses a stand-in; none by default.
      ('epic', 1, 'sponsor', NULL),
      ('feature', 1, 'product_owner', 'sponsor'),
      ('functional_spec', 1, 'product_owner', 'sponsor'),
      -- Another Solution Architect stands in by the rule itself: authors never count.
      ('functional_spec', 2, 'solution_architect', NULL),
      ('user_story', 1, 'product_owner', 'sponsor'),
      ('ux_ui_design', 1, 'product_owner', 'sponsor'),
      -- The Tech Lead approves when the architect wrote it.
      ('technical_spec', 1, 'solution_architect', 'tech_lead'),
      -- Written by a Tech Lead: the architect, or another Tech Lead.
      ('development_preparation', 1, 'solution_architect', 'tech_lead'),
      ('test_strategy', 1, 'product_owner', 'sponsor'),
      ('test_strategy', 2, 'tech_lead', 'solution_architect'),
      -- Written by a Developer; the architect approves when a Tech Lead wrote it.
      ('implementation', 1, 'tech_lead', 'solution_architect'),
      ('qa_validation', 1, 'product_owner', 'sponsor'),
      -- The Product Owner and the Sponsor, both. Another Product Owner stands
      -- in by the rule itself when the Product Owner wrote the release.
      ('acceptance_release', 1, 'product_owner', NULL),
      ('acceptance_release', 2, 'sponsor', NULL)
    ) AS d(stage, position, role, stand_in)
    WHERE p_stage IS NULL OR d.stage = p_stage;
END $$;
GRANT EXECUTE ON FUNCTION app.add_default_approval_rules(uuid, uuid, text) TO dp_app;

SELECT set_config('app.tenant_id', '', false);
