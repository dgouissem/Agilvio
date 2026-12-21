-- Foreign keys to projects are checked by a query that row-level security
-- also filters. The new tables are empty, so any company context will do;
-- it is cleared again at the end.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- CreateEnum
CREATE TYPE "ItemStatus" AS ENUM ('not_started', 'draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'superseded');

-- CreateTable
CREATE TABLE "items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "owner_id" UUID NOT NULL,
    "status" "ItemStatus" NOT NULL DEFAULT 'draft',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "form_key" TEXT NOT NULL,
    "form_version" INTEGER NOT NULL,
    "content_language" "Language" NOT NULL,
    "contributor_ids" UUID[],
    "tags" TEXT[],
    "data" JSONB NOT NULL DEFAULT '{}',
    "lists" JSONB,
    "editor_ids" UUID[],
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item_counters" (
    "tenant_id" UUID NOT NULL,
    "prefix" TEXT NOT NULL,
    "last" INTEGER NOT NULL,

    CONSTRAINT "item_counters_pkey" PRIMARY KEY ("tenant_id","prefix")
);

-- CreateTable
CREATE TABLE "tenant_lists" (
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "entries" JSONB NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_lists_pkey" PRIMARY KEY ("tenant_id","key")
);

-- CreateIndex
CREATE INDEX "items_tenant_id_project_id_stage_idx" ON "items"("tenant_id", "project_id", "stage");

-- CreateIndex
CREATE UNIQUE INDEX "items_tenant_id_id_key" ON "items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "items_tenant_id_code_key" ON "items"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "item_versions_tenant_id_item_id_number_key" ON "item_versions"("tenant_id", "item_id", "number");

-- AddForeignKey
ALTER TABLE "items" ADD CONSTRAINT "items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "items" ADD CONSTRAINT "items_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_versions" ADD CONSTRAINT "item_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_versions" ADD CONSTRAINT "item_versions_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_counters" ADD CONSTRAINT "item_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_lists" ADD CONSTRAINT "tenant_lists_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written: row-level security, fixed tenant, and data rules (Epic 2).

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['items', 'item_versions', 'item_counters', 'tenant_lists']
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

ALTER TABLE items ADD CONSTRAINT items_known_stage
  CHECK (stage IN ('business_request', 'epic', 'feature', 'functional_spec', 'user_story'));
ALTER TABLE items ADD CONSTRAINT items_title_length
  CHECK (char_length(btrim(title)) BETWEEN 1 AND 120);
ALTER TABLE item_versions ADD CONSTRAINT item_versions_data_object
  CHECK (jsonb_typeof(data) = 'object');
ALTER TABLE tenant_lists ADD CONSTRAINT tenant_lists_known_key
  CHECK (key IN ('strategic_goals', 'definition_of_ready'));
ALTER TABLE tenant_lists ADD CONSTRAINT tenant_lists_entries_array
  CHECK (jsonb_typeof(entries) = 'array');

-- Items and their versions are never deleted: they are part of the record.
REVOKE DELETE ON items, item_versions FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
