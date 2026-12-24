import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 10: implementation record (release 4 backlog, Epic 14). A Developer
 * records how one approved development plan was built: the pull requests
 * that implement it (decision Q1: from the release 2 code links), changes
 * from the technical specification, the tests added, and the plan's
 * Definition of Done ticked or explained. The story goes to QA only when its
 * code is merged and the plan's tasks are done or explained.
 */
export const IMPLEMENTATION_V1: FormDefinition = {
  key: 'implementation',
  version: 1,
  codePrefix: 'IM',
  fields: [
    { key: 'plan', type: 'link', target: 'development_preparation', many: false, required: true },
    {
      key: 'pull_requests',
      type: 'repeatable',
      minItems: 1,
      columns: [
        // The pull request's address; the screen shows its repository, number, title and state.
        { key: 'pull_request', type: 'choice', choices: { derived: 'plan_pull_requests' }, noAiDraft: true },
        { key: 'note', type: 'short_text', maxLength: 300 },
      ],
    },
    { key: 'branch', type: 'short_text', maxLength: 120, noAiDraft: true },
    { key: 'summary', type: 'long_text', required: true },
    {
      key: 'open_tasks',
      type: 'repeatable',
      columns: [
        { key: 'task', type: 'choice', choices: { derived: 'plan_open_tasks' }, noAiDraft: true },
        { key: 'reason', type: 'short_text', maxLength: 300 },
      ],
    },
    {
      key: 'deviations',
      type: 'repeatable',
      columns: [
        { key: 'component', type: 'choice', choices: { derived: 'plan_tech_components' } },
        { key: 'change', type: 'short_text', maxLength: 300 },
        { key: 'reason', type: 'short_text', maxLength: 300 },
      ],
    },
    { key: 'tests_added', type: 'long_text', required: true },
    { key: 'coverage_report', type: 'short_text', maxLength: 500, noAiDraft: true },
    { key: 'definition_of_done', type: 'checklist', items: { tenantList: 'definition_of_done' } },
    {
      key: 'dod_exceptions',
      type: 'repeatable',
      columns: [
        { key: 'item', type: 'choice', choices: { tenantList: 'definition_of_done' } },
        { key: 'reason', type: 'short_text', maxLength: 300 },
      ],
    },
    {
      key: 'known_issues',
      type: 'repeatable',
      columns: [
        { key: 'issue', type: 'short_text', maxLength: 300 },
        { key: 'impact', type: 'choice', choices: { list: 'risk_impact' } },
        { key: 'follow_up', type: 'short_text', maxLength: 300 },
      ],
    },
    { key: 'release_notes_hint', type: 'short_text', maxLength: 300 },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'plan_not_approved', severity: 'error', field: 'plan', when: [{ linkedNotApproved: 'plan' }] },
    {
      id: 'no_merged_pull_request',
      severity: 'error',
      field: 'pull_requests',
      when: [{ noColumnChoiceIn: { field: 'pull_requests', column: 'pull_request' }, source: '@plan_merged_pull_requests' }],
    },
    {
      id: 'pull_request_unlinked',
      severity: 'error',
      field: 'pull_requests',
      when: [{ columnChoicesNotIn: { field: 'pull_requests', column: 'pull_request' }, source: '@plan_pull_requests' }],
    },
    {
      id: 'task_not_done',
      severity: 'error',
      field: 'open_tasks',
      when: [{ choicesNotInColumn: '@plan_open_tasks', table: { field: 'open_tasks', column: 'task' } }],
    },
    { id: 'task_reason_missing', severity: 'error', field: 'open_tasks', when: [{ anyRow: 'open_tasks', where: [{ anyEmpty: ['task', 'reason'] }] }] },
    {
      id: 'done_unexplained',
      severity: 'error',
      field: 'definition_of_done',
      when: [{ checklistUnexplained: 'definition_of_done', reasons: { field: 'dod_exceptions', column: 'item', reason: 'reason' } }],
    },
    {
      id: 'component_not_in_spec',
      severity: 'error',
      field: 'deviations',
      when: [{ columnChoicesNotIn: { field: 'deviations', column: 'component' }, source: '@plan_tech_components' }],
    },
    {
      id: 'ci_not_passed',
      severity: 'warning',
      field: 'pull_requests',
      when: [{ columnChoiceIn: { field: 'pull_requests', column: 'pull_request' }, source: '@plan_merged_pull_requests_ci_not_passed' }],
    },
    { id: 'deviation_without_component', severity: 'warning', field: 'deviations', when: [{ anyRow: 'deviations', where: [{ empty: 'component' }] }] },
  ],
};
