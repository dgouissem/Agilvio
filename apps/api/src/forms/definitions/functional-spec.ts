import type { FieldDefinition, FormDefinition } from '../types.js';
import { OPEN_QUESTIONS } from './feature.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 4: Functional specification (field catalogue, 15 fields). Covers one
 * or more approved Features (decision 6). Requirements and rules get
 * platform numbers (FR-01, RULE-01) that user stories point to.
 */
export const FUNCTIONAL_SPEC_V1: FormDefinition = {
  key: 'functional_spec',
  version: 1,
  codePrefix: 'FS',
  fields: [
    { key: 'features', type: 'link', target: 'feature', many: true, minItems: 1 },
    { key: 'context', type: 'long_text', required: true },
    {
      key: 'actors',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'actor', type: 'short_text' },
        { key: 'description', type: 'short_text', maxLength: 300 },
        { key: 'kind', type: 'choice', choices: { list: 'actor_kind' } },
      ],
    },
    {
      key: 'requirements',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'FR' },
        { key: 'text', type: 'long_text', maxLength: 2000 },
        { key: 'priority', type: 'choice', choices: { list: 'requirement_priority' } },
        { key: 'source', type: 'short_text' },
      ],
    },
    {
      key: 'rules',
      type: 'repeatable',
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'RULE' },
        { key: 'rule', type: 'long_text', maxLength: 2000 },
        { key: 'example', type: 'short_text', maxLength: 300 },
      ],
    },
    {
      key: 'data_items',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'item', type: 'short_text' },
        { key: 'meaning', type: 'short_text', maxLength: 300 },
        { key: 'format', type: 'short_text' },
        { key: 'mandatory', type: 'boolean' },
        { key: 'source', type: 'short_text' },
        { key: 'personal', type: 'boolean' },
      ],
    },
    { key: 'process', type: 'long_text', required: true },
    {
      key: 'exceptions',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'scenario', type: 'short_text', maxLength: 300 },
        { key: 'expected', type: 'long_text', maxLength: 2000 },
      ],
    },
    {
      key: 'permissions',
      type: 'repeatable',
      columns: [
        { key: 'actor', type: 'short_text' },
        { key: 'action', type: 'short_text', maxLength: 300 },
        { key: 'allowed_when', type: 'short_text', maxLength: 300 },
      ],
    },
    {
      key: 'nfrs',
      type: 'repeatable',
      columns: [
        { key: 'category', type: 'choice', choices: { list: 'nfr_category' } },
        { key: 'requirement', type: 'long_text', maxLength: 2000 },
        { key: 'target', type: 'short_text', maxLength: 300 },
        { key: 'consulted', type: 'short_text' },
      ],
    },
    { key: 'assumptions', type: 'list' },
    OPEN_QUESTIONS,
    { key: 'business_analyst', type: 'person', required: true },
    // Required because the default rule makes this person an approver.
    { key: 'solution_architect', type: 'person', required: true },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'feature_not_approved', severity: 'error', field: 'features', when: [{ linkedNotApproved: 'features' }] },
    {
      id: 'unknown_actor',
      severity: 'error',
      field: 'permissions',
      when: [{ columnNotIn: { field: 'permissions', column: 'actor' }, source: { field: 'actors', column: 'actor' } }],
    },
    {
      id: 'blocking_question_open',
      severity: 'error',
      field: 'open_questions',
      when: [{ anyRow: 'open_questions', where: [{ equals: 'blocking', value: true }, { in: 'state', values: ['open', undefined] }] }],
    },
    // Often a GDPR gap in the EU.
    {
      id: 'personal_data_no_privacy',
      severity: 'warning',
      field: 'nfrs',
      when: [
        { anyRow: 'data_items', where: [{ equals: 'personal', value: true }] },
        { noRow: 'nfrs', where: [{ in: 'category', values: ['privacy', 'security'] }] },
      ],
    },
    { id: 'requirement_without_source', severity: 'warning', field: 'requirements', when: [{ anyRow: 'requirements', where: [{ empty: 'source' }] }] },
  ],
};

/** US-2101: how a person reaches a goal, step by step. User stories point to UC-01 as they do to FR-01. */
const USE_CASES: FieldDefinition = {
  key: 'use_cases',
  type: 'repeatable',
  columns: [
    { key: 'id', type: 'auto_id', prefix: 'UC' },
    { key: 'goal', type: 'short_text', maxLength: 300 },
    { key: 'actor', type: 'short_text' },
    { key: 'steps', type: 'long_text', maxLength: 2000 },
    { key: 'result', type: 'short_text', maxLength: 300 },
  ],
};

/** Version 2 (release 5, US-2101): use cases after the process, optional. */
export const FUNCTIONAL_SPEC_V2: FormDefinition = {
  ...FUNCTIONAL_SPEC_V1,
  version: 2,
  fields: FUNCTIONAL_SPEC_V1.fields.flatMap((f) => (f.key === 'process' ? [f, USE_CASES] : [f])),
  checks: [
    ...(FUNCTIONAL_SPEC_V1.checks ?? []),
    {
      id: 'use_case_unknown_actor',
      severity: 'error',
      field: 'use_cases',
      when: [{ columnNotIn: { field: 'use_cases', column: 'actor' }, source: { field: 'actors', column: 'actor' } }],
    },
    {
      id: 'use_case_incomplete',
      severity: 'warning',
      field: 'use_cases',
      when: [{ anyRow: 'use_cases', where: [{ anyEmpty: ['goal', 'actor', 'steps', 'result'] }] }],
    },
  ],
};
