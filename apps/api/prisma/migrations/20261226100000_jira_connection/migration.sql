-- Epic 19, F19.1: company admins are told when Jira needs a new approval (US-1902).

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

ALTER TABLE notifications DROP CONSTRAINT notifications_known_kind;
ALTER TABLE notifications ADD CONSTRAINT notifications_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit',
                  'requirement_uncovered', 'criterion_changed', 'tool_approval_needed'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_known_kind;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_known_kind
  CHECK (kind IN ('mention', 'review_requested', 'review_invited', 'review_reminder',
                  'item_approved', 'item_changes_requested', 'item_rejected', 'ado_edit',
                  'requirement_uncovered', 'criterion_changed', 'tool_approval_needed'));

SELECT set_config('app.tenant_id', '', false);
