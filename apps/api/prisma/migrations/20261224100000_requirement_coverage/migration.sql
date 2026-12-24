-- F10.2 Requirement coverage (US-1006). Hand-written (see PR 13).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

-- The owners of a technical specification hear when a newly approved
-- functional specification adds a requirement no component covers.
ALTER TABLE notifications DROP CONSTRAINT notifications_known_kind;
ALTER TABLE notifications ADD CONSTRAINT notifications_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit',
                  'requirement_uncovered'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_known_kind;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit',
                  'requirement_uncovered'));

SELECT set_config('app.tenant_id', '', false);
