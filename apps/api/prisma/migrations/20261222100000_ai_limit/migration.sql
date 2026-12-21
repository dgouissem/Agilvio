-- F5.5 AI safety, logging and cost (US-516 to US-519). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- US-519, decision Q7: AI is included up to a monthly limit per company,
-- starting at EUR 50. Warning at 80 %, paused at 100 %.
ALTER TABLE "tenant_settings" ADD COLUMN "ai_monthly_limit_eur" NUMERIC(10, 2) NOT NULL DEFAULT 50;
ALTER TABLE tenant_settings ADD CONSTRAINT tenant_settings_ai_limit_not_negative CHECK (ai_monthly_limit_eur >= 0);

-- US-517: monthly reports read by company and month.
CREATE INDEX "ai_requests_tenant_id_user_id_created_at_idx" ON "ai_requests"("tenant_id", "user_id", "created_at");

SELECT set_config('app.tenant_id', '', false);
