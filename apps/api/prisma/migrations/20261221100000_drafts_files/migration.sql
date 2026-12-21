-- Foreign keys to items are checked by a query that row-level security also
-- filters. The new table is empty, so any company context will do.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- CreateEnum
CREATE TYPE "ScanStatus" AS ENUM ('pending', 'clean', 'malicious', 'failed');

-- AlterTable
ALTER TABLE "item_versions" ADD COLUMN     "updated_by" UUID;

-- CreateTable
CREATE TABLE "item_files" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "blob_path" TEXT NOT NULL,
    "scan_status" "ScanStatus" NOT NULL DEFAULT 'pending',
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "item_files_tenant_id_item_id_idx" ON "item_files"("tenant_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "item_files_tenant_id_id_key" ON "item_files"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "item_files" ADD CONSTRAINT "item_files_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_files" ADD CONSTRAINT "item_files_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written: row-level security and data rules for attachments (US-208).

ALTER TABLE item_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_files FORCE ROW LEVEL SECURITY;
CREATE POLICY item_files_tenant_isolation ON item_files
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
CREATE TRIGGER item_files_tenant_fixed BEFORE UPDATE ON item_files
  FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change();

-- 25 MB per file (spec v0.8, confirmed by Dhaker 2026-12-19).
ALTER TABLE item_files ADD CONSTRAINT item_files_size_limit CHECK (size BETWEEN 0 AND 26214400);
ALTER TABLE item_files ADD CONSTRAINT item_files_name_length CHECK (char_length(name) BETWEEN 1 AND 255);

-- Files stay on record with their item: the API may not delete them.
REVOKE DELETE ON item_files FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
