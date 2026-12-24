import type { FormDefinition } from '../types.js';
import { OPEN_QUESTIONS } from './feature.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 7: technical specification (release 3 backlog, Epic 10). How one
 * approved Feature is built (decision Q1): components and the functional
 * requirements each covers, interfaces, data, security, quality targets,
 * decisions and risks. Every requirement of the Feature's approved
 * functional specification must be covered by a component.
 */
export const TECHNICAL_SPEC_V1: FormDefinition = {
  key: 'technical_spec',
  version: 1,
  codePrefix: 'TS',
  fields: [
    { key: 'feature', type: 'link', target: 'feature', many: false, required: true },
    { key: 'context', type: 'long_text', required: true },
    { key: 'architecture', type: 'long_text', required: true },
    {
      key: 'components',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'CMP' },
        { key: 'component', type: 'short_text' },
        { key: 'responsibility', type: 'short_text', maxLength: 300 },
        { key: 'requirements', type: 'multi_choice', choices: { derived: 'feature_spec_requirements' } },
      ],
    },
    {
      key: 'interfaces',
      type: 'repeatable',
      columns: [
        { key: 'name', type: 'short_text' },
        { key: 'direction', type: 'choice', choices: { list: 'interface_direction' } },
        { key: 'protocol', type: 'short_text', maxLength: 60 },
        { key: 'owner', type: 'short_text', noAiDraft: true },
      ],
    },
    { key: 'data_model', type: 'long_text' },
    { key: 'security', type: 'long_text', required: true },
    {
      key: 'performance',
      type: 'repeatable',
      columns: [
        { key: 'measure', type: 'short_text' },
        { key: 'target', type: 'short_text' },
      ],
    },
    { key: 'observability', type: 'long_text' },
    { key: 'constraints', type: 'long_text' },
    {
      key: 'decisions',
      type: 'repeatable',
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'DEC' },
        { key: 'decision', type: 'short_text', maxLength: 300 },
        { key: 'reason', type: 'long_text', maxLength: 2000 },
        { key: 'alternatives', type: 'short_text', maxLength: 300 },
      ],
    },
    {
      key: 'risks',
      type: 'repeatable',
      columns: [
        { key: 'risk', type: 'short_text', maxLength: 300 },
        { key: 'impact', type: 'choice', choices: { list: 'risk_impact' } },
        { key: 'mitigation', type: 'short_text', maxLength: 300 },
      ],
    },
    OPEN_QUESTIONS,
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'feature_not_approved', severity: 'error', field: 'feature', when: [{ linkedNotApproved: 'feature' }] },
    // Nothing to cover yet: the Feature has no approved functional specification.
    { id: 'spec_not_approved', severity: 'error', field: 'feature', when: [{ empty: '@feature_spec_requirements' }] },
    {
      id: 'requirement_without_component',
      severity: 'error',
      field: 'components',
      when: [{ choicesNotInColumn: '@feature_spec_requirements', table: { field: 'components', column: 'requirements' } }],
    },
    {
      id: 'requirement_not_in_spec',
      severity: 'error',
      field: 'components',
      when: [{ columnChoicesNotIn: { field: 'components', column: 'requirements' }, source: '@feature_spec_requirements' }],
    },
    {
      id: 'high_risk_no_mitigation',
      severity: 'error',
      field: 'risks',
      when: [{ anyRow: 'risks', where: [{ equals: 'impact', value: 'high' }, { empty: 'mitigation' }] }],
    },
    {
      id: 'blocking_question_open',
      severity: 'error',
      field: 'open_questions',
      when: [{ anyRow: 'open_questions', where: [{ equals: 'blocking', value: true }, { in: 'state', values: ['open', undefined] }] }],
    },
    { id: 'security_too_short', severity: 'warning', field: 'security', when: [{ fewerWords: 'security', min: 20 }] },
    {
      id: 'interface_without_owner',
      severity: 'warning',
      field: 'interfaces',
      when: [{ anyRow: 'interfaces', where: [{ empty: 'owner' }] }],
    },
  ],
};
