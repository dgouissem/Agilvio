-- F6.3 Reading back from Azure DevOps (US-608 to US-610). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-608: what Azure DevOps says about the work: shown apart from the
-- platform status, never written into item versions.
ALTER TABLE external_references
  ADD COLUMN "sent_fields" JSONB,
  ADD COLUMN "ado_rev" INTEGER,
  ADD COLUMN "ado_state" TEXT,
  ADD COLUMN "ado_sprint" TEXT,
  ADD COLUMN "ado_assignee" TEXT,
  ADD COLUMN "ado_effort" DOUBLE PRECISION,
  ADD COLUMN "ado_remaining_work" DOUBLE PRECISION,
  ADD COLUMN "ado_changed_at" TIMESTAMPTZ(3),
  ADD COLUMN "read_at" TIMESTAMPTZ(3),
  ADD COLUMN "missing" BOOLEAN NOT NULL DEFAULT false;

-- US-609 (decision Q1): an edit made in Azure DevOps to a platform-owned
-- field. It never changes approved content: the owner starts a new version
-- from it (which needs approval) or keeps the approved text, which is put
-- back in Azure DevOps. Both values are kept, so nothing is lost.
CREATE TABLE "ado_proposals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "work_item_id" TEXT NOT NULL,
    "ado_rev" INTEGER NOT NULL,
    "changed_by" TEXT,
    "changed_at" TIMESTAMPTZ(3),
    "approved_version" INTEGER NOT NULL,
    "fields" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "new_version" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ado_proposals_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ado_proposals_tenant_id_item_id_status_idx" ON "ado_proposals"("tenant_id", "item_id", "status");
CREATE UNIQUE INDEX "ado_proposals_one_open_per_item" ON "ado_proposals"("tenant_id", "item_id") WHERE status = 'open';

ALTER TABLE "ado_proposals" ADD CONSTRAINT "ado_proposals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_proposals" ADD CONSTRAINT "ado_proposals_tenant_id_project_id_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ado_proposals" ADD CONSTRAINT "ado_proposals_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE ado_proposals ADD CONSTRAINT ado_proposals_known_status CHECK (status IN ('open', 'applied', 'kept_approved', 'superseded'));
ALTER TABLE ado_proposals ADD CONSTRAINT ado_proposals_decided CHECK (status IN ('open', 'superseded') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL));

ALTER TABLE ado_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ado_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY ado_proposals_tenant_isolation ON ado_proposals
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
REVOKE DELETE ON ado_proposals FROM dp_app;

-- The owner hears about an edit made in Azure DevOps.
ALTER TABLE notifications DROP CONSTRAINT notifications_known_kind;
ALTER TABLE notifications ADD CONSTRAINT notifications_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_known_kind;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit'));

SELECT set_config('app.tenant_id', '', false);
