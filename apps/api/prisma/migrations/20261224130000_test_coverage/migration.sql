-- F12.2 Test coverage (US-1206). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- The owner of a test strategy hears when a newly approved user story
-- rewords or drops an acceptance criterion that its test cases check.
ALTER TABLE notifications DROP CONSTRAINT notifications_known_kind;
ALTER TABLE notifications ADD CONSTRAINT notifications_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit',
                  'requirement_uncovered', 'criterion_changed'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_known_kind;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit',
                  'requirement_uncovered', 'criterion_changed'));

SELECT set_config('app.tenant_id', '', false);
