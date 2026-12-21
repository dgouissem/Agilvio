import type { FieldDefinition, FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/** Questions to answer, on the Feature and the functional specification. */
export const OPEN_QUESTIONS: FieldDefinition = {
  key: 'open_questions',
  type: 'repeatable',
  columns: [
    { key: 'question', type: 'short_text', maxLength: 300 },
    { key: 'asked_of', type: 'short_text', noAiDraft: true },
    { key: 'answer', type: 'long_text', maxLength: 2000, noAiDraft: true },
    { key: 'state', type: 'choice', choices: { list: 'question_state' } },
    { key: 'blocking', type: 'boolean' },
  ],
};

/**
 * Stage 3: Feature (field catalogue, 16 fields). One capability of exactly
 * one approved Epic (Azure DevOps allows one parent).
 */
export const FEATURE_V1: FormDefinition = {
  key: 'feature',
  version: 1,
  codePrefix: 'FE',
  fields: [
    { key: 'parent_epic', type: 'link', target: 'epic', many: false, required: true },
    { key: 'capability', type: 'derived_choice', source: 'epic_capabilities', many: false, allowOther: true, required: true },
    { key: 'description', type: 'long_text', required: true },
    { key: 'user_value', type: 'long_text', required: true },
    { key: 'in_scope', type: 'list', minItems: 1 },
    { key: 'out_of_scope', type: 'list' },
    { key: 'business_rules', type: 'list' },
    { key: 'acceptance_conditions', type: 'list', minItems: 1 },
    OPEN_QUESTIONS,
    { key: 'product_owner', type: 'person', required: true },
    { key: 'business_analyst', type: 'person' },
    { key: 'priority', type: 'choice', choices: { list: 'priority' }, required: true },
    { key: 'size', type: 'choice', choices: { list: 'size' } },
    { key: 'target_release', type: 'short_text', maxLength: 60, noAiDraft: true },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'parent_not_approved', severity: 'error', field: 'parent_epic', when: [{ linkedNotApproved: 'parent_epic' }] },
    {
      id: 'blocking_question_open',
      severity: 'error',
      field: 'open_questions',
      when: [{ anyRow: 'open_questions', where: [{ equals: 'blocking', value: true }, { in: 'state', values: ['open', undefined] }] }],
    },
    // Stage 4 needs one, so the warning comes early.
    { id: 'no_business_analyst', severity: 'warning', field: 'business_analyst', when: [{ empty: 'business_analyst' }] },
    { id: 'size_xl', severity: 'warning', field: 'size', when: [{ valueIn: 'size', values: ['xl'] }] },
  ],
};
