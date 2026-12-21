/** One field of every type, and a context to draw them in: shared by the form tests. */
import type { FieldContext, FieldDefinition } from '../core/items.models';

export const context: FieldContext = {
  members: [{ id: 'm1', displayName: 'Rita Requester' }],
  lists: { definition_of_ready: [{ key: 'estimated' }, { key: 'c-1', label: 'Security reviewed' }], strategic_goals: [] },
  linkable: { business_request: [{ id: 'i1', code: 'BR-0001', title: 'Mobile account opening', status: 'approved' }] },
  choiceLists: { urgency: ['low', 'medium', 'high', 'critical'] },
  options: {
    capability: [{ value: 'Identity check', label: 'Identity check' }],
    reqs: [{ value: 'FS-0001/FR-01', label: 'FS-0001 FR-01: Scan the ID card' }],
  },
  data: { persona: 'new customer', need: 'to open an account on my phone', benefit: 'I do not visit a branch' },
};

export const ALL_TYPES: FieldDefinition[] = [
  { key: 'description', type: 'long_text', required: true },
  { key: 'urgency_reason', type: 'short_text' },
  { key: 'urgency', type: 'choice', choices: { list: 'urgency' } },
  { key: 'benefit_types', type: 'multi_choice', choices: { list: 'urgency' } },
  { key: 'requester', type: 'person' },
  { key: 'contributors', type: 'people' },
  { key: 'requested_by', type: 'date' },
  { key: 'score', type: 'number', min: 1, max: 100 },
  { key: 'sources', type: 'link', target: 'business_request', many: true },
  { key: 'tags', type: 'tags' },
  { key: 'in_scope', type: 'list', minItems: 1 },
  { key: 'success_measures', type: 'repeatable', columns: [{ key: 'measure', type: 'short_text' }, { key: 'by_when', type: 'date' }] },
  { key: 'attachments', type: 'attachments' },
  { key: 'ready', type: 'checklist', items: { tenantList: 'definition_of_ready' } },
  { key: 'must', type: 'boolean' },
  { key: 'capability', type: 'derived_choice', source: 'epic_capabilities', many: false, allowOther: true },
];
