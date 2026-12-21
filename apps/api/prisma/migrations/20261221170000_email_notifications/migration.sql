-- Epic 3, F3.4: notifications by email (US-315) and email choices (US-316).

-- Notifications written before this change were never meant to be emailed.
ALTER TABLE "notifications" ADD COLUMN "email_state" TEXT NOT NULL DEFAULT 'skipped';
ALTER TABLE "notifications" ALTER COLUMN "email_state" SET DEFAULT 'pending';
ALTER TABLE "notifications" ADD COLUMN "emailed_at" TIMESTAMPTZ(3);
CREATE INDEX "notifications_tenant_id_email_state_idx" ON "notifications"("tenant_id", "email_state");
ALTER TABLE notifications ADD CONSTRAINT notifications_email_state
  CHECK (email_state IN ('pending', 'sending', 'sent', 'skipped', 'failed'));

CREATE TABLE "notification_preferences" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "email" BOOLEAN NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("tenant_id","user_id","kind")
);
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written: isolation and rules.
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_preferences_tenant_isolation ON notification_preferences
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE TRIGGER notification_preferences_tenant_fixed BEFORE UPDATE ON notification_preferences
  FOR EACH ROW EXECUTE FUNCTION app.forbid_tenant_change();
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected'));

-- An email that left (or was turned off) is never sent again.
CREATE FUNCTION app.email_once() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.email_state IN ('sent', 'skipped', 'failed') AND NEW.email_state <> OLD.email_state THEN
    RAISE EXCEPTION 'a notification is emailed at most once' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.email_state = 'sending' AND NEW.email_state NOT IN ('sending', 'sent', 'failed') THEN
    RAISE EXCEPTION 'a notification is emailed at most once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notifications_email_once BEFORE UPDATE OF email_state ON notifications
  FOR EACH ROW EXECUTE FUNCTION app.email_once();
