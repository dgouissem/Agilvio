import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 1: Business request (field catalogue, 19 fields). Risks and
 * dependencies become links to shared records with US-407.
 */
export const BUSINESS_REQUEST_V1: FormDefinition = {
  key: 'business_request',
  version: 1,
  codePrefix: 'BR',
  fields: [
    { key: 'description', type: 'long_text', required: true },
    { key: 'problem', type: 'long_text', required: true },
    { key: 'current_situation', type: 'long_text', required: true },
    { key: 'desired_outcome', type: 'long_text', required: true },
    {
      key: 'success_measures',
      type: 'repeatable',
      columns: [
        { key: 'measure', type: 'short_text' },
        { key: 'today', type: 'short_text', maxLength: 60 },
        { key: 'target', type: 'short_text', maxLength: 60 },
        { key: 'by_when', type: 'date' },
      ],
    },
    { key: 'business_value', type: 'long_text', required: true },
    { key: 'benefit_types', type: 'multi_choice', choices: { list: 'benefit_type' } },
    {
      key: 'impacted_groups',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'group', type: 'short_text' },
        { key: 'how_affected', type: 'short_text', maxLength: 300 },
        { key: 'rough_size', type: 'short_text', maxLength: 60 },
      ],
    },
    { key: 'in_scope', type: 'list', minItems: 1 },
    { key: 'out_of_scope', type: 'list' },
    { key: 'constraints', type: 'list' },
    { key: 'assumptions', type: 'list' },
    { key: 'urgency', type: 'choice', choices: { list: 'urgency' }, required: true },
    {
      key: 'urgency_reason',
      type: 'short_text',
      maxLength: 300,
      requiredWhen: { field: 'urgency', in: ['high', 'critical'] },
    },
    { key: 'requested_by', type: 'date' },
    { key: 'requester', type: 'person', required: true },
    { key: 'business_owner', type: 'person', required: true },
    // Optional at stage 1, required on the Epic (field catalogue decision 7).
    { key: 'sponsor', type: 'person' },
    ...SHARED_TAIL,
  ],
  checks: [
    // Catches "see attached" or "urgent".
    { id: 'problem_too_short', severity: 'error', field: 'problem', when: [{ shorterThan: 'problem', min: 50 }] },
    { id: 'business_owner_inactive', severity: 'error', field: 'business_owner', when: [{ notActiveMember: 'business_owner' }] },
    // Outcomes must be "measurable or explainable", so this only warns.
    {
      id: 'no_measurable_outcome',
      severity: 'warning',
      field: 'success_measures',
      when: [{ empty: 'success_measures' }, { noNumber: 'desired_outcome' }],
    },
    { id: 'date_soon', severity: 'warning', field: 'requested_by', when: [{ dateWithinDays: 'requested_by', days: 30 }] },
  ],
};
