-- Foreign keys between the new tables are checked under row-level security;
-- they are empty, so any company context will do until the backfill below.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- CreateEnum
CREATE TYPE "RuleSetStatus" AS ENUM ('draft', 'published');

-- DropForeignKey
ALTER TABLE "comments" DROP CONSTRAINT "comments_parent_fkey";

-- AlterTable
ALTER TABLE "item_versions" ADD COLUMN     "rule_set_version" INTEGER;

-- CreateTable
CREATE TABLE "approval_rule_sets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "RuleSetStatus" NOT NULL DEFAULT 'draft',
    "note" TEXT,
    "created_by" UUID,
    "published_by" UUID,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_rule_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_stage_rules" (
    "tenant_id" UUID NOT NULL,
    "rule_set_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "reason_to_reject" BOOLEAN NOT NULL DEFAULT true,
    "reason_for_changes" BOOLEAN NOT NULL DEFAULT true,
    "reason_to_approve" BOOLEAN NOT NULL DEFAULT false,
    "review_days" INTEGER NOT NULL DEFAULT 5,

    CONSTRAINT "approval_stage_rules_pkey" PRIMARY KEY ("tenant_id","rule_set_id","stage")
);

-- CreateTable
CREATE TABLE "approval_steps" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rule_set_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "role" TEXT,
    "user_id" UUID,
    "everyone" BOOLEAN NOT NULL DEFAULT false,
    "min_count" INTEGER NOT NULL DEFAULT 1,
    "after_previous" BOOLEAN NOT NULL DEFAULT false,
    "stand_in_role" TEXT,
    "stand_in_user_id" UUID,

    CONSTRAINT "approval_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "approval_rule_sets_tenant_id_id_key" ON "approval_rule_sets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_rule_sets_tenant_id_version_key" ON "approval_rule_sets"("tenant_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "approval_steps_tenant_id_rule_set_id_stage_position_key" ON "approval_steps"("tenant_id", "rule_set_id", "stage", "position");

-- AddForeignKey
ALTER TABLE "approval_rule_sets" ADD CONSTRAINT "approval_rule_sets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_stage_rules" ADD CONSTRAINT "approval_stage_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_stage_rules" ADD CONSTRAINT "approval_stage_rules_tenant_id_rule_set_id_fkey" FOREIGN KEY ("tenant_id", "rule_set_id") REFERENCES "approval_rule_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_tenant_id_rule_set_id_fkey" FOREIGN KEY ("tenant_id", "rule_set_id") REFERENCES "approval_rule_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written: isolation, the two locked rules, and the default template
-- (Epic 3, F3.1, US-301 to US-304).

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_rule_sets', 'approval_stage_rules', 'approval_steps']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = app.current_tenant_id()) '
      'WITH CHECK (tenant_id = app.current_tenant_id())',
      t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change()',
      t || '_tenant_fixed', t);
  END LOOP;
END $$;

ALTER TABLE approval_stage_rules ADD CONSTRAINT approval_stage_rules_known_stage
  CHECK (stage IN ('business_request', 'epic', 'feature', 'functional_spec', 'user_story'));
ALTER TABLE approval_stage_rules ADD CONSTRAINT approval_stage_rules_review_days
  CHECK (review_days BETWEEN 1 AND 60);
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_known_stage
  CHECK (stage IN ('business_request', 'epic', 'feature', 'functional_spec', 'user_story'));
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_position CHECK (position BETWEEN 1 AND 10);
-- A step asks either a role or one named person.
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_who
  CHECK ((role IS NULL) <> (user_id IS NULL));
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_stand_in
  CHECK (stand_in_role IS NULL OR stand_in_user_id IS NULL);
-- Locked rule: every step asks at least one person (US-304).
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_at_least_one
  CHECK (min_count BETWEEN 1 AND 20);
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_known_roles
  CHECK ((role IS NULL OR role IN ('requester', 'product_owner', 'sponsor', 'business_analyst', 'solution_architect',
    'scrum_master', 'ux_designer', 'tech_lead', 'developer', 'qa_engineer', 'devops_engineer', 'stakeholder', 'release_owner'))
    AND (stand_in_role IS NULL OR stand_in_role IN ('requester', 'product_owner', 'sponsor', 'business_analyst',
    'solution_architect', 'scrum_master', 'ux_designer', 'tech_lead', 'developer', 'qa_engineer', 'devops_engineer',
    'stakeholder', 'release_owner')));
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_stage_rule_fkey
  FOREIGN KEY (tenant_id, rule_set_id, stage) REFERENCES approval_stage_rules (tenant_id, rule_set_id, stage);
ALTER TABLE approval_rule_sets ADD CONSTRAINT approval_rule_sets_note_length
  CHECK (note IS NULL OR char_length(note) <= 500);
ALTER TABLE approval_rule_sets ADD CONSTRAINT approval_rule_sets_published
  CHECK ((status = 'published') = (published_at IS NOT NULL));

-- One draft at a time per company.
CREATE UNIQUE INDEX approval_rule_sets_one_draft ON approval_rule_sets (tenant_id) WHERE status = 'draft';

-- A published rule set never changes: reviews point to it.
CREATE FUNCTION app.lock_published_rule_parts() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  set_status "RuleSetStatus";
BEGIN
  SELECT status INTO set_status FROM approval_rule_sets
    WHERE id = COALESCE(NEW.rule_set_id, OLD.rule_set_id);
  IF set_status = 'published' THEN
    RAISE EXCEPTION 'published approval rules can not be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER approval_steps_locked BEFORE INSERT OR UPDATE OR DELETE ON approval_steps
  FOR EACH ROW EXECUTE FUNCTION app.lock_published_rule_parts();
CREATE TRIGGER approval_stage_rules_locked BEFORE INSERT OR UPDATE OR DELETE ON approval_stage_rules
  FOR EACH ROW EXECUTE FUNCTION app.lock_published_rule_parts();

-- Publishing: only a complete draft, and once published nothing changes.
-- Locked rule: every stage keeps at least one step (US-304).
CREATE FUNCTION app.check_rule_set_publish() RETURNS trigger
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
      FROM unnest(ARRAY['business_request', 'epic', 'feature', 'functional_spec', 'user_story']) AS s
      WHERE NOT EXISTS (SELECT 1 FROM approval_steps st WHERE st.rule_set_id = NEW.id AND st.stage = s);
    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'every stage needs at least one approver; missing: %', missing
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_rule_sets_publish BEFORE UPDATE ON approval_rule_sets
  FOR EACH ROW EXECUTE FUNCTION app.check_rule_set_publish();

-- Rule sets are the record of each company's policy over time.
REVOKE DELETE ON approval_rule_sets FROM dp_app;

-- The default template (field catalogue, "Default template"), added to a
-- draft rule set. Also used by "Reset to default" (US-310).
CREATE FUNCTION app.add_default_approval_rules(p_tenant uuid, p_rule_set uuid, p_stage text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO approval_stage_rules (tenant_id, rule_set_id, stage)
    SELECT p_tenant, p_rule_set, s
    FROM unnest(ARRAY['business_request', 'epic', 'feature', 'functional_spec', 'user_story']) AS s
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
      ('user_story', 1, 'product_owner', 'sponsor')
    ) AS d(stage, position, role, stand_in)
    WHERE p_stage IS NULL OR d.stage = p_stage;
END $$;
GRANT EXECUTE ON FUNCTION app.add_default_approval_rules(uuid, uuid, text) TO dp_app;

-- A new company starts with version 1 of the default template, published.
CREATE FUNCTION app.seed_default_approval_rules(p_tenant uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  rs uuid := gen_random_uuid();
BEGIN
  INSERT INTO approval_rule_sets (id, tenant_id, version, status, note)
    VALUES (rs, p_tenant, 1, 'draft', 'Default template');
  PERFORM app.add_default_approval_rules(p_tenant, rs);
  UPDATE approval_rule_sets SET status = 'published', published_at = now() WHERE id = rs;
END $$;

-- Existing companies get the default template too.
DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, false);
    PERFORM app.seed_default_approval_rules(t);
  END LOOP;
END $$;

SELECT set_config('app.tenant_id', '', false);
