-- Foreign keys to items are checked by a query that row-level security also
-- filters. The new table is empty, so any company context will do.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- AlterTable
ALTER TABLE "item_versions" ADD COLUMN     "decided_at" TIMESTAMPTZ(3),
ADD COLUMN     "status" "ItemStatus" NOT NULL DEFAULT 'draft',
ADD COLUMN     "submitted_at" TIMESTAMPTZ(3),
ADD COLUMN     "submitted_by" UUID;

-- AlterTable
ALTER TABLE "items" ADD COLUMN     "blocked_at" TIMESTAMPTZ(3),
ADD COLUMN     "blocked_by" UUID,
ADD COLUMN     "blocked_reason" TEXT;

-- CreateTable
CREATE TABLE "item_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" "ItemStatus",
    "to_status" "ItemStatus",
    "comment" TEXT,
    "actor_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "item_history_tenant_id_item_id_created_at_idx" ON "item_history"("tenant_id", "item_id", "created_at");

-- AddForeignKey
ALTER TABLE "item_history" ADD CONSTRAINT "item_history_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_history" ADD CONSTRAINT "item_history_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written: statuses, locked versions and history (Epic 2, F2.4).

-- Existing versions take their item's status.
ALTER TABLE item_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE items NO FORCE ROW LEVEL SECURITY;
UPDATE item_versions v SET status = i.status FROM items i WHERE i.id = v.item_id AND i.tenant_id = v.tenant_id;
ALTER TABLE item_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE items FORCE ROW LEVEL SECURITY;

ALTER TABLE item_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_history FORCE ROW LEVEL SECURITY;
CREATE POLICY item_history_tenant_isolation ON item_history
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

-- History is a record: written once, never changed or deleted.
REVOKE UPDATE, DELETE ON item_history FROM dp_app;
CREATE FUNCTION app.forbid_history_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'item history can not be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER item_history_append_only
  BEFORE UPDATE OR DELETE ON item_history
  FOR EACH ROW EXECUTE FUNCTION app.forbid_history_change();

ALTER TABLE items ADD CONSTRAINT items_blocked_reason
  CHECK ((blocked_reason IS NULL) = (blocked_at IS NULL)
     AND (blocked_reason IS NULL OR char_length(btrim(blocked_reason)) BETWEEN 1 AND 500));
ALTER TABLE item_history ADD CONSTRAINT item_history_comment_length
  CHECK (comment IS NULL OR char_length(comment) <= 2000);

-- A version that left Draft is locked (design decision 4b): once submitted,
-- only its status and decision fields may change, whoever asks. Moving back
-- to Draft (withdraw) or Changes requested reopens it for edits.
CREATE FUNCTION app.lock_version_content() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status NOT IN ('draft', 'changes_requested')
     AND (NEW.data IS DISTINCT FROM OLD.data
       OR NEW.contributor_ids IS DISTINCT FROM OLD.contributor_ids
       OR NEW.tags IS DISTINCT FROM OLD.tags
       OR NEW.content_language IS DISTINCT FROM OLD.content_language
       OR NEW.lists IS DISTINCT FROM OLD.lists
       OR NEW.editor_ids IS DISTINCT FROM OLD.editor_ids
       OR NEW.form_key IS DISTINCT FROM OLD.form_key
       OR NEW.form_version IS DISTINCT FROM OLD.form_version
       OR NEW.number IS DISTINCT FROM OLD.number) THEN
    RAISE EXCEPTION 'version % is % and can not be changed', OLD.number, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_versions_locked
  BEFORE UPDATE ON item_versions
  FOR EACH ROW EXECUTE FUNCTION app.lock_version_content();

-- One open version at a time: at most one Draft, In review or Changes
-- requested version per item.
CREATE UNIQUE INDEX item_versions_one_open ON item_versions (tenant_id, item_id)
  WHERE status IN ('draft', 'in_review', 'changes_requested');

SELECT set_config('app.tenant_id', '', false);
