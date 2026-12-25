-- Release 5, F19.3 Read back from Jira (US-1909, US-1911). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-1909: a company names its Jira statuses as it likes, in any language.
-- Jira says itself which ones mean finished; null for tools that do not.
ALTER TABLE external_references ADD COLUMN board_done BOOLEAN;
ALTER TABLE tool_tasks ADD COLUMN board_done BOOLEAN;
ALTER TABLE tool_defects ADD COLUMN board_done BOOLEAN;

-- US-1911: calls per company, tool and hour. Counts only, no content.
CREATE TABLE "tool_usage" (
    "tenant_id" UUID NOT NULL,
    "system" TEXT NOT NULL,
    "hour" TIMESTAMPTZ(3) NOT NULL,
    "calls" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "refused" INTEGER NOT NULL,

    CONSTRAINT "tool_usage_pkey" PRIMARY KEY ("tenant_id", "system", "hour")
);
ALTER TABLE "tool_usage" ADD CONSTRAINT "tool_usage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE tool_usage ADD CONSTRAINT tool_usage_known_system CHECK (system IN ('azure_devops', 'jira', 'github_issues'));
ALTER TABLE tool_usage ADD CONSTRAINT tool_usage_counts CHECK (calls >= 0 AND points >= 0 AND refused >= 0);

ALTER TABLE tool_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE tool_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tool_usage_tenant_isolation ON tool_usage
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
REVOKE DELETE ON tool_usage FROM dp_app;

SELECT set_config('app.tenant_id', '', false);
