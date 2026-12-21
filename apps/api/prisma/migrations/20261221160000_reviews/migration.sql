-- Epic 3, F3.3: reviews (US-311 to US-314).
-- Foreign keys to items are checked under row-level security; the new table
-- is empty, so any company context will do.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

CREATE TYPE "ReviewStatus" AS ENUM ('waiting', 'pending', 'approved', 'changes_requested', 'rejected', 'not_needed', 'cancelled');

CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "round" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "step_position" INTEGER,
    "needed" INTEGER,
    "after_previous" BOOLEAN NOT NULL DEFAULT false,
    "user_id" UUID NOT NULL,
    "stand_in" BOOLEAN NOT NULL DEFAULT false,
    "status" "ReviewStatus" NOT NULL,
    "reason" TEXT,
    "asked_at" TIMESTAMPTZ(3),
    "due_at" TIMESTAMPTZ(3),
    "reminded_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),
    "invited_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "reviews_tenant_id_item_id_version_number_round_idx" ON "reviews"("tenant_id", "item_id", "version_number", "round");
CREATE INDEX "reviews_tenant_id_user_id_status_idx" ON "reviews"("tenant_id", "user_id", "status");

ALTER TABLE "reviews" ADD CONSTRAINT "reviews_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written: isolation and the review rules.

ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY reviews_tenant_isolation ON reviews
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE TRIGGER reviews_tenant_fixed BEFORE UPDATE ON reviews
  FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change();

ALTER TABLE reviews ADD CONSTRAINT reviews_version_fkey
  FOREIGN KEY (tenant_id, item_id, version_number) REFERENCES item_versions (tenant_id, item_id, number) ON DELETE RESTRICT;
ALTER TABLE reviews ADD CONSTRAINT reviews_known_kind CHECK (kind IN ('approver', 'reviewer'));
-- Approvers belong to a step; invited reviewers never decide.
ALTER TABLE reviews ADD CONSTRAINT reviews_approver_step
  CHECK ((kind = 'approver') = (step_position IS NOT NULL AND needed IS NOT NULL));
ALTER TABLE reviews ADD CONSTRAINT reviews_reviewer_never_decides
  CHECK (kind = 'approver' OR status IN ('pending', 'not_needed', 'cancelled'));
ALTER TABLE reviews ADD CONSTRAINT reviews_needed CHECK (needed IS NULL OR needed >= 1);
ALTER TABLE reviews ADD CONSTRAINT reviews_reason_length CHECK (reason IS NULL OR char_length(reason) <= 2000);
ALTER TABLE reviews ADD CONSTRAINT reviews_decided
  CHECK ((status IN ('approved', 'changes_requested', 'rejected')) = (decided_at IS NOT NULL));
CREATE UNIQUE INDEX reviews_one_per_step ON reviews (tenant_id, item_id, version_number, round, step_position, user_id)
  WHERE kind = 'approver';
CREATE UNIQUE INDEX reviews_one_invitation ON reviews (tenant_id, item_id, version_number, user_id)
  WHERE kind = 'reviewer';

-- Locked rule, at the database level (decision 2): the item's owner and
-- everyone who edited the version are never asked and never decide. Also:
-- a decision is final, and is only taken on a version that is in review.
CREATE FUNCTION app.check_review() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_owner uuid;
  v_editors uuid[];
  v_status "ItemStatus";
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('approved', 'changes_requested', 'rejected', 'not_needed', 'cancelled') THEN
      RAISE EXCEPTION 'a review that is closed can not change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.user_id <> OLD.user_id OR NEW.item_id <> OLD.item_id OR NEW.version_number <> OLD.version_number
       OR NEW.kind <> OLD.kind OR NEW.round <> OLD.round OR NEW.step_position IS DISTINCT FROM OLD.step_position THEN
      RAISE EXCEPTION 'who a review asks can not change' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.kind = 'approver' THEN
    SELECT i.owner_id, v.editor_ids, v.status INTO v_owner, v_editors, v_status
      FROM items i JOIN item_versions v ON v.item_id = i.id AND v.number = NEW.version_number
      WHERE i.id = NEW.item_id;
    IF NEW.user_id = v_owner OR NEW.user_id = ANY (v_editors) THEN
      RAISE EXCEPTION 'nobody approves their own work' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status IN ('approved', 'changes_requested', 'rejected') AND v_status <> 'in_review' THEN
      RAISE EXCEPTION 'only a version in review can be decided' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reviews_check BEFORE INSERT OR UPDATE ON reviews
  FOR EACH ROW EXECUTE FUNCTION app.check_review();

-- Reviews are the record of who decided what.
REVOKE DELETE ON reviews FROM dp_app;

-- New notification kinds for reviews and decisions.
ALTER TABLE notifications DROP CONSTRAINT notifications_known_kind;
ALTER TABLE notifications ADD CONSTRAINT notifications_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected'));

-- The reminder job (US-314) visits each company in turn, in that company's
-- context. It only needs the list of company ids.
CREATE FUNCTION app.company_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM tenants ORDER BY id
$$;
REVOKE ALL ON FUNCTION app.company_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_ids() TO dp_app;

-- Restores a rule an earlier migration dropped by mistake
-- (20261221140000_approval_rules): a reply answers a comment of the same company.
ALTER TABLE comments ADD CONSTRAINT comments_parent_fkey
  FOREIGN KEY (tenant_id, parent_id) REFERENCES comments (tenant_id, id) ON DELETE RESTRICT;

SELECT set_config('app.tenant_id', '', false);
