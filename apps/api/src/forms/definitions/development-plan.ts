import type { FormDefinition } from '../types.js';
import { OPEN_QUESTIONS } from './feature.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 8: development preparation (release 3 backlog, Epic 11). The Tech
 * Lead splits one approved User Story (decision Q1) into technical tasks
 * with estimates, each on a component of the Feature's approved technical
 * specification, and agrees the Definition of Done. On approval the tasks
 * go to the Azure DevOps board (F11.2, decision Q3).
 */
export const DEVELOPMENT_PLAN_V1: FormDefinition = {
  key: 'development_preparation',
  version: 1,
  codePrefix: 'DP',
  fields: [
    { key: 'story', type: 'link', target: 'user_story', many: false, required: true },
    { key: 'approach', type: 'long_text', required: true },
    {
      key: 'tasks',
      type: 'repeatable',
      minItems: 1,
      total: 'estimate',
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'TSK' },
        { key: 'task', type: 'short_text', maxLength: 300 },
        { key: 'kind', type: 'choice', choices: { list: 'task_kind' } },
        { key: 'component', type: 'choice', choices: { derived: 'story_tech_components' } },
        // Hours; planning values people give, never AI drafts.
        { key: 'estimate', type: 'number', min: 0, max: 1000, noAiDraft: true },
      ],
    },
    { key: 'branch', type: 'short_text', maxLength: 120, required: true, noAiDraft: true },
    { key: 'configuration', type: 'long_text' },
    { key: 'environments', type: 'multi_choice', choices: { tenantList: 'environments' } },
    {
      key: 'feature_flags',
      type: 'repeatable',
      columns: [
        { key: 'flag', type: 'short_text', maxLength: 80 },
        { key: 'purpose', type: 'short_text', maxLength: 300 },
        { key: 'default', type: 'boolean' },
      ],
    },
    { key: 'quality', type: 'long_text' },
    { key: 'definition_of_done', type: 'checklist', items: { tenantList: 'definition_of_done' } },
    // An item left unticked needs a reason; items the team adds for this story.
    {
      key: 'dod_exceptions',
      type: 'repeatable',
      columns: [
        { key: 'item', type: 'choice', choices: { tenantList: 'definition_of_done' } },
        { key: 'reason', type: 'short_text', maxLength: 300 },
      ],
    },
    { key: 'dod_additions', type: 'list', maxLength: 200, maxItems: 20 },
    { key: 'dependencies', type: 'long_text' },
    OPEN_QUESTIONS,
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'story_not_approved', severity: 'error', field: 'story', when: [{ linkedNotApproved: 'story' }] },
    // Nothing to build on yet: the story's Feature has no approved technical specification.
    { id: 'tech_spec_not_approved', severity: 'error', field: 'story', when: [{ empty: '@story_tech_components' }] },
    { id: 'task_estimate', severity: 'error', field: 'tasks', when: [{ anyRow: 'tasks', where: [{ emptyOrAbove: 'estimate', max: 40 }] }] },
    {
      id: 'component_not_in_spec',
      severity: 'error',
      field: 'tasks',
      when: [{ columnChoicesNotIn: { field: 'tasks', column: 'component' }, source: '@story_tech_components' }],
    },
    {
      id: 'done_unexplained',
      severity: 'error',
      field: 'definition_of_done',
      when: [{ checklistUnexplained: 'definition_of_done', reasons: { field: 'dod_exceptions', column: 'item', reason: 'reason' } }],
    },
    {
      id: 'blocking_question_open',
      severity: 'error',
      field: 'open_questions',
      when: [{ anyRow: 'open_questions', where: [{ equals: 'blocking', value: true }, { in: 'state', values: ['open', undefined] }] }],
    },
    {
      id: 'component_without_task',
      severity: 'warning',
      field: 'tasks',
      when: [{ choicesNotInColumn: '@story_tech_components', table: { field: 'tasks', column: 'component' } }],
    },
    { id: 'branch_pattern', severity: 'warning', field: 'branch', when: [{ breaksPattern: 'branch' }] },
  ],
};
