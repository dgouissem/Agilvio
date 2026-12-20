-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN     "details" JSONB;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "platform_operator" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "support_access_grants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "operator_user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_access_grants_operator_user_id_expires_at_idx" ON "support_access_grants"("operator_user_id", "expires_at");

-- AddForeignKey
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_operator_user_id_fkey" FOREIGN KEY ("operator_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written: rights and row-level security (US-109, US-111).

-- Only the 13 project roles of spec v0.8 section 3.1 can be stored.
ALTER TABLE project_memberships ADD CONSTRAINT project_memberships_known_roles CHECK (
  roles <@ ARRAY['requester', 'product_owner', 'sponsor', 'business_analyst',
                 'solution_architect', 'scrum_master', 'ux_designer', 'tech_lead',
                 'developer', 'qa_engineer', 'devops_engineer', 'stakeholder',
                 'release_owner']::text[]
);

-- The API may update a person's sign-in link, name and language, never their
-- platform operator flag: that is set by the owner only.
REVOKE UPDATE ON TABLE users FROM dp_app;
GRANT UPDATE (keycloak_subject, display_name, preferred_language) ON TABLE users TO dp_app;

-- Support access grants: visible to the company and to the operator holding
-- them; created only for oneself, with a reason, for at most 4 hours; never
-- deleted (they are part of the audit trail).
ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access_grants FORCE ROW LEVEL SECURITY;

CREATE POLICY support_access_grants_read ON support_access_grants FOR SELECT
  USING (
    tenant_id = app.tenant_id_or_null()
    OR operator_user_id = app.user_id_or_null()
  );
CREATE POLICY support_access_grants_insert ON support_access_grants FOR INSERT
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND operator_user_id = app.user_id_or_null()
    AND length(trim(reason)) >= 10
    AND expires_at <= now() + interval '4 hours'
  );
CREATE POLICY support_access_grants_revoke ON support_access_grants FOR UPDATE
  USING (operator_user_id = app.user_id_or_null())
  WITH CHECK (operator_user_id = app.user_id_or_null() AND expires_at <= now() + interval '4 hours');

REVOKE DELETE ON TABLE support_access_grants FROM dp_app;

CREATE TRIGGER support_access_grants_tenant_fixed
  BEFORE UPDATE ON support_access_grants
  FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change();
