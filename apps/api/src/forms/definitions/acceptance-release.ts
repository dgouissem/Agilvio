import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 12: acceptance and release (release 4 backlog, Epic 16). Started in
 * the project, it gathers Features whose latest QA validation is approved
 * (decision Q4), records the acceptance of each, lists the accepted defects
 * as known issues, and plans the release: notes, date, deployment plan, a
 * way back and the company's go-live checklist. The Product Owner's
 * approval of the release records who accepted.
 */
export const ACCEPTANCE_RELEASE_V1: FormDefinition = {
  key: 'acceptance_release',
  version: 1,
  codePrefix: 'RL',
  fields: [
    { key: 'version', type: 'short_text', maxLength: 100, required: true, noAiDraft: true },
    { key: 'features', type: 'derived_choice', source: 'ready_features', many: true, allowOther: false, required: true, minItems: 1, noAiDraft: true },
    {
      key: 'acceptance',
      type: 'repeatable',
      columns: [
        { key: 'feature', type: 'choice', choices: { options: 'features' }, noAiDraft: true },
        { key: 'accepted', type: 'boolean', noAiDraft: true },
        { key: 'notes', type: 'short_text', maxLength: 500 },
      ],
    },
    {
      key: 'known_issues',
      type: 'repeatable',
      columns: [
        { key: 'defect', type: 'choice', choices: { derived: 'release_accepted_defects' }, noAiDraft: true },
        { key: 'workaround', type: 'short_text', maxLength: 500 },
      ],
    },
    { key: 'release_notes', type: 'long_text', required: true },
    { key: 'planned_at', type: 'date', required: true, noAiDraft: true },
    { key: 'planned_window', type: 'short_text', maxLength: 100, noAiDraft: true },
    { key: 'environment', type: 'choice', choices: { tenantList: 'environments' }, required: true, noAiDraft: true },
    { key: 'deployment_steps', type: 'long_text', required: true },
    { key: 'rollback', type: 'long_text', required: true },
    {
      key: 'communication',
      type: 'repeatable',
      columns: [
        { key: 'audience', type: 'short_text', maxLength: 200 },
        { key: 'channel', type: 'short_text', maxLength: 200 },
        { key: 'when', type: 'short_text', maxLength: 100 },
      ],
    },
    { key: 'checklist', type: 'checklist', items: { tenantList: 'go_live_checklist' } },
    {
      key: 'checklist_exceptions',
      type: 'repeatable',
      columns: [
        { key: 'item', type: 'choice', choices: { tenantList: 'go_live_checklist' } },
        { key: 'reason', type: 'short_text', maxLength: 300 },
      ],
    },
    ...SHARED_TAIL,
  ],
  checks: [
    // US-1601: only Features whose latest QA validation is approved.
    { id: 'feature_not_ready', severity: 'error', field: 'features', when: [{ notInOptions: 'features' }] },
    // US-1602: every Feature answered; one not accepted leaves the release.
    { id: 'acceptance_missing', severity: 'error', field: 'acceptance', when: [{ choicesNotInColumn: 'features', table: { field: 'acceptance', column: 'feature' } }] },
    { id: 'feature_not_accepted', severity: 'error', field: 'acceptance', when: [{ anyRow: 'acceptance', where: [{ equals: 'accepted', value: false }] }] },
    { id: 'feature_open_defect', severity: 'error', field: 'features', when: [{ notEmpty: '@release_open_defect_features' }] },
    { id: 'workaround_missing', severity: 'error', field: 'known_issues', when: [{ anyRow: 'known_issues', where: [{ anyEmpty: ['defect', 'workaround'] }] }] },
    {
      id: 'checklist_unexplained',
      severity: 'error',
      field: 'checklist',
      when: [{ checklistUnexplained: 'checklist', reasons: { field: 'checklist_exceptions', column: 'item', reason: 'reason' } }],
    },
    {
      id: 'accepted_defect_not_listed',
      severity: 'warning',
      field: 'known_issues',
      when: [{ choicesNotInColumn: '@release_accepted_defects', table: { field: 'known_issues', column: 'defect' } }],
    },
    { id: 'story_without_implementation', severity: 'warning', field: 'features', when: [{ notEmpty: '@release_stories_without_implementation' }] },
    { id: 'planned_soon', severity: 'warning', field: 'planned_at', when: [{ dateWithinDays: 'planned_at', days: 1 }] },
  ],
};
