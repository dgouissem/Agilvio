import en from '../../public/i18n/en.json';
import fr from '../../public/i18n/fr.json';

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((acc, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? { ...acc, [path]: value } : { ...acc, ...flatten(value, path) };
  }, {});
}

const languages: Record<string, Record<string, string>> = { en: flatten(en), fr: flatten(fr) };

describe('translations (US-113)', () => {
  it('English and French have exactly the same keys', () => {
    expect(Object.keys(languages['fr']).sort()).toEqual(Object.keys(languages['en']).sort());
  });

  it('has no empty text', () => {
    for (const [lang, entries] of Object.entries(languages)) {
      for (const [key, text] of Object.entries(entries)) {
        expect(text.trim(), `${lang}: ${key}`).not.toBe('');
      }
    }
  });

  it('keeps the same placeholders in both languages', () => {
    const placeholders = (text: string) => (text.match(/{{\s*\w+\s*}}/g) ?? []).sort();
    for (const key of Object.keys(languages['en'])) {
      expect(placeholders(languages['fr'][key]), key).toEqual(placeholders(languages['en'][key]));
    }
  });

  it('never shows the AGILIVIO brand in the pilot (US-114)', () => {
    for (const entries of Object.values(languages)) {
      for (const text of Object.values(entries)) expect(text).not.toMatch(/agilivio/i);
    }
  });
});

describe('role names', () => {
  it('every project role has a name and a help text in both languages', async () => {
    const { PROJECT_ROLES } = await import('./core/api.models');
    for (const entries of Object.values(languages)) {
      for (const role of PROJECT_ROLES) {
        expect(entries[`roles.${role}.name`], role).toBeTruthy();
        expect(entries[`roles.${role}.help`], role).toBeTruthy();
      }
    }
  });
});

describe('audit log labels', () => {
  // Every action the API writes. The API test audit-labels.spec.ts checks the
  // same list against the API source.
  const ACTIONS = [
    'tenant.created',
    'tenant.settings_changed',
    'tenant.ai_switched',
    'tenant.ai_limit_changed',
    'tenant.ai_style_changed',
    'ai_suggestion.decided',
    'ai_finding.dismissed',
    'agent_handoff.created',
    'tenant.handoff_roles_changed',
    'tenant.branch_pattern_changed',
    'ado_task.removed',
    'plan.tasks_sent_to_ado',
    'integration.connected',
    'integration.updated',
    'integration.tested',
    'integration.disconnected',
    'project.ado_mapped',
    'project.ado_unmapped',
    'integration.repositories_chosen',
    'project.github_mapped',
    'project.github_unmapped',
    'integration.publish_method_changed',
    'item.published_to_github',
    'project.prompts_published_to_github',
    'project.github_publish_all',
    'project.read_from_ado',
    'item.code_linked',
    'item.code_unlinked',
    'project.code_repositories_changed',
    'sync_job.failed',
    'sync_job.retried',
    'sync_job.resolved',
    'item.sent_to_ado',
    'item.updated_in_ado',
    'project.ado_backfill',
    'ado_proposal.opened',
    'ado_proposal.applied',
    'ado_proposal.kept_approved',
    'item.linked_to_ado',
    'project.ai_switched',
    'project.created',
    'project.member.added',
    'project.member.changed',
    'project.member.removed',
    'permission.denied',
    'support.access_opened',
    'support.access_closed',
    'support.view',
    'person.invited',
    'person.invitation_resent',
    'person.joined',
    'person.deactivated',
    'person.reactivated',
    'person.joined_via_sso',
    'sso.saved',
    'sso.removed',
    'item.created',
    'item.draft_saved',
    'list.changed',
    'file.uploaded',
    'file.opened',
    'item.submitted',
    'item.withdrawn',
    'item.approved',
    'item.changes_requested',
    'item.rejected',
    'item.reopened',
    'item.superseded',
    'item.blocked',
    'item.unblocked',
    'comment.added',
    'comment.resolved',
    'comment.reopened',
    'approval_rules.draft_started',
    'approval_rules.stage_saved',
    'approval_rules.stage_reset',
    'approval_rules.stages_added',
    'approval_rules.published',
    'approval_rules.draft_discarded',
    'review.decided',
    'review.reviewer_invited',
    'record.created',
    'record.updated',
    'record.closed',
    'record.linked',
    'record.unlinked',
    'item_link.added',
    'item_link.removed',
    'export.created',
    'project.settings.changed',
  ];

  it('every audited action has a label in both languages', () => {
    for (const entries of Object.values(languages)) {
      for (const action of ACTIONS) expect(entries[`audit.actions.${action.replaceAll('.', '_')}`], action).toBeTruthy();
    }
  });

  it('every record type in the filter has a label in both languages', async () => {
    const { RECORD_TYPES } = await import('./features/admin/audit-page');
    for (const entries of Object.values(languages)) {
      for (const type of RECORD_TYPES) expect(entries[`audit.recordTypes.${type}`], type).toBeTruthy();
    }
  });

  it('every notification kind has a menu line and an email setting in both languages', async () => {
    const { NOTIFICATION_KINDS } = await import('./features/notification-settings/notification-settings-page');
    for (const entries of Object.values(languages)) {
      for (const kind of NOTIFICATION_KINDS) {
        expect(entries[`notifications.${kind}`], kind).toBeTruthy();
        expect(entries[`emailSettings.kinds.${kind}`], kind).toBeTruthy();
      }
    }
  });
});
