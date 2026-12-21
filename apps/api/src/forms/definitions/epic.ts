import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 2: Epic (field catalogue, 17 fields). Written by the Product Owner
 * from approved business requests. Risks and dependencies become links to
 * shared records with US-407.
 */
export const EPIC_V1: FormDefinition = {
  key: 'epic',
  version: 1,
  codePrefix: 'EP',
  fields: [
    { key: 'source_requests', type: 'link', target: 'business_request', many: true, minItems: 1 },
    { key: 'objective', type: 'long_text', required: true },
    { key: 'business_outcome', type: 'long_text', required: true },
    { key: 'strategic_goals', type: 'multi_choice', choices: { tenantList: 'strategic_goals' }, minItems: 1 },
    { key: 'alignment_note', type: 'short_text', maxLength: 300 },
    { key: 'in_scope', type: 'list', minItems: 1 },
    { key: 'out_of_scope', type: 'list' },
    { key: 'expected_value', type: 'long_text', required: true },
    { key: 'expected_amount', type: 'number', min: 0 },
    { key: 'expected_currency', type: 'choice', choices: { list: 'currency' } },
    {
      key: 'success_measures',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'measure', type: 'short_text' },
        { key: 'baseline', type: 'short_text', maxLength: 60 },
        { key: 'target', type: 'short_text', maxLength: 60 },
        { key: 'by_when', type: 'date' },
      ],
    },
    { key: 'capabilities', type: 'list', minItems: 1 },
    { key: 'assumptions', type: 'list' },
    {
      key: 'stakeholders',
      type: 'repeatable',
      columns: [
        { key: 'who', type: 'short_text' },
        { key: 'role', type: 'short_text' },
        { key: 'interest', type: 'short_text', maxLength: 60 },
      ],
    },
    { key: 'sponsor', type: 'person', required: true },
    { key: 'priority', type: 'choice', choices: { list: 'priority' }, required: true },
    { key: 'value_score', type: 'number', min: 1, max: 100, integer: true },
    { key: 'start_date', type: 'date' },
    { key: 'target_date', type: 'date' },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'source_not_approved', severity: 'error', field: 'source_requests', when: [{ linkedNotApproved: 'source_requests' }] },
    // The default rule makes the Sponsor the approver: it would be approving their own work.
    { id: 'sponsor_is_owner', severity: 'error', field: 'sponsor', when: [{ sameValue: ['sponsor', '$owner'] }] },
    { id: 'measure_without_date', severity: 'warning', field: 'success_measures', when: [{ anyRow: 'success_measures', where: [{ empty: 'by_when' }] }] },
    { id: 'too_many_capabilities', severity: 'warning', field: 'capabilities', when: [{ moreThan: 'capabilities', max: 10 }] },
  ],
};
