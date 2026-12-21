-- Foreign keys to items are checked by a query that row-level security also
-- filters. The new tables are empty, so any company context will do.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- CreateTable
CREATE TABLE "comments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "field" TEXT,
    "parent_id" UUID,
    "body" TEXT NOT NULL,
    "author_id" UUID NOT NULL,
    "mention_ids" UUID[],
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "item_id" UUID,
    "comment_id" UUID,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "comments_tenant_id_item_id_created_at_idx" ON "comments"("tenant_id", "item_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "comments_tenant_id_id_key" ON "comments"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "notifications_tenant_id_user_id_created_at_idx" ON "notifications"("tenant_id", "user_id", "created_at");

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written: row-level security and data rules for comments (F2.5).

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['comments', 'notifications']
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

-- A reply answers a comment of the same item and company.
ALTER TABLE comments ADD CONSTRAINT comments_parent_fkey
  FOREIGN KEY (tenant_id, parent_id) REFERENCES comments (tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE comments ADD CONSTRAINT comments_body_length
  CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000);
ALTER TABLE comments ADD CONSTRAINT comments_resolved_together
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL));
ALTER TABLE notifications ADD CONSTRAINT notifications_known_kind
  CHECK (kind IN ('mention'));

-- Comments stay on record; the text itself is never rewritten.
REVOKE DELETE ON comments, notifications FROM dp_app;
REVOKE UPDATE ON comments FROM dp_app;
GRANT UPDATE (resolved_at, resolved_by) ON comments TO dp_app;

SELECT set_config('app.tenant_id', '', false);
