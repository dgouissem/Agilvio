import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 5: User story (field catalogue, 16 fields). Part of one approved
 * Feature; points to the requirements of the approved specification that
 * covers it.
 */
export const USER_STORY_V1: FormDefinition = {
  key: 'user_story',
  version: 1,
  codePrefix: 'US',
  fields: [
    { key: 'parent_feature', type: 'link', target: 'feature', many: false, required: true },
    { key: 'requirements', type: 'derived_choice', source: 'spec_requirements', many: true, allowOther: false, minItems: 1 },
    { key: 'persona', type: 'derived_choice', source: 'spec_actors', many: false, allowOther: true, required: true },
    { key: 'need', type: 'short_text', maxLength: 300, required: true },
    { key: 'benefit', type: 'short_text', maxLength: 300, required: true },
    { key: 'statement', type: 'statement', parts: ['persona', 'need', 'benefit'] },
    { key: 'description', type: 'long_text' },
    {
      key: 'acceptance_criteria',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'given', type: 'short_text', maxLength: 300 },
        { key: 'when', type: 'short_text', maxLength: 300 },
        { key: 'then', type: 'short_text', maxLength: 300 },
        { key: 'text', type: 'long_text', maxLength: 2000 },
      ],
    },
    { key: 'rules', type: 'derived_choice', source: 'spec_rules', many: true, allowOther: true },
    { key: 'priority', type: 'choice', choices: { list: 'priority' }, required: true },
    { key: 'story_points', type: 'choice', choices: { list: 'story_points' } },
    { key: 'ready_checklist', type: 'checklist', items: { tenantList: 'definition_of_ready' } },
    { key: 'business_analyst', type: 'person' },
    { key: 'design_links', type: 'list', maxLength: 500, noAiDraft: true },
    { key: 'iteration', type: 'short_text', maxLength: 60, noAiDraft: true },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'parent_not_approved', severity: 'error', field: 'parent_feature', when: [{ linkedNotApproved: 'parent_feature' }] },
    { id: 'requirement_not_in_spec', severity: 'error', field: 'requirements', when: [{ notInOptions: 'requirements' }] },
    {
      id: 'criterion_incomplete',
      severity: 'error',
      field: 'acceptance_criteria',
      when: [{ anyRow: 'acceptance_criteria', where: [{ partly: ['given', 'when', 'then'] }] }],
    },
    { id: 'not_ready', severity: 'error', field: 'ready_checklist', when: [{ checklistIncomplete: 'ready_checklist' }] },
    { id: 'too_many_criteria', severity: 'warning', field: 'acceptance_criteria', when: [{ moreThan: 'acceptance_criteria', max: 8 }] },
    { id: 'points_13', severity: 'warning', field: 'story_points', when: [{ valueIn: 'story_points', values: ['13'] }] },
  ],
};

/** Version 2 (release 5, US-2102): the use cases of the approved specification the story covers, optional. */
export const USER_STORY_V2: FormDefinition = {
  ...USER_STORY_V1,
  version: 2,
  fields: USER_STORY_V1.fields.flatMap((f): FormDefinition['fields'] =>
    f.key === 'requirements' ? [f, { key: 'use_cases', type: 'derived_choice', source: 'spec_use_cases', many: true, allowOther: false }] : [f],
  ),
  checks: [
    ...(USER_STORY_V1.checks ?? []),
    { id: 'use_case_not_in_spec', severity: 'error', field: 'use_cases', when: [{ notInOptions: 'use_cases' }] },
  ],
};
