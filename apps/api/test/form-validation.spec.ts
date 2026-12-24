/** US-202: every field type saves and validates, from its definition alone. */
import { describe, expect, it } from 'vitest';
import { validateFormData, type ValidationContext } from '../src/forms/validate.js';
import type { FormDefinition } from '../src/forms/types.js';

const MEMBER = '11111111-1111-4111-8111-111111111111';
const STRANGER = '22222222-2222-4222-8222-222222222222';
const REQUEST = '33333333-3333-4333-8333-333333333333';

/** A test form with one field of every type. */
const SHOWCASE: FormDefinition = {
  key: 'epic',
  version: 99,
  codePrefix: 'EP',
  fields: [
    { key: 'short', type: 'short_text', maxLength: 10 },
    { key: 'long', type: 'long_text' },
    { key: 'urgency', type: 'choice', choices: { list: 'urgency' } },
    { key: 'goals', type: 'multi_choice', choices: { tenantList: 'strategic_goals' } },
    { key: 'labels', type: 'tags' },
    { key: 'owner', type: 'person' },
    { key: 'team', type: 'people' },
    { key: 'due', type: 'date' },
    { key: 'score', type: 'number', min: 1, max: 100, integer: true },
    { key: 'sources', type: 'link', target: 'business_request', many: true },
    { key: 'parent', type: 'link', target: 'business_request', many: false },
    {
      key: 'measures',
      type: 'repeatable',
      columns: [
        { key: 'measure', type: 'short_text' },
        { key: 'target', type: 'number' },
        { key: 'kind', type: 'choice', choices: { list: 'actor_kind' } },
        { key: 'must', type: 'boolean' },
      ],
    },
    { key: 'scope', type: 'list', maxLength: 20 },
    { key: 'attachments', type: 'attachments' },
    { key: 'ready', type: 'checklist', items: { tenantList: 'definition_of_ready' } },
  ],
};

const ctx: ValidationContext = {
  members: new Set([MEMBER]),
  files: new Set(['44444444-4444-4444-8444-444444444444']),
  tenantLists: { strategic_goals: ['digital_first'], definition_of_ready: ['estimated', 'fits_sprint'], definition_of_done: [], environments: [], go_live_checklist: [] },
  linkable: { business_request: new Set([REQUEST]) },
};

const check = (data: unknown) => validateFormData(SHOWCASE, data, ctx);

describe('form data validation', () => {
  it('accepts a value of every type and stores it cleaned', () => {
    const { data, errors } = check({
      short: '  Hello  ',
      long: 'Para one\n\nPara two\n\n',
      urgency: 'high',
      goals: ['digital_first', 'digital_first'],
      labels: [' regulatory ', 'regulatory', ''],
      owner: MEMBER,
      team: [MEMBER],
      due: '2027-06-30',
      score: 80,
      sources: [REQUEST],
      parent: REQUEST,
      measures: [{ measure: 'Abandonment', target: 15, kind: 'external', must: true }, { measure: '', target: '' }],
      scope: [' Current accounts ', ''],
      attachments: [{ label: 'Spec', url: 'https://example.com/spec.pdf' }, { label: '', url: '' }],
      ready: ['estimated'],
    });
    expect(errors).toEqual([]);
    expect(data).toEqual({
      short: 'Hello',
      long: 'Para one\n\nPara two',
      urgency: 'high',
      goals: ['digital_first'],
      labels: ['regulatory'],
      owner: MEMBER,
      team: [MEMBER],
      due: '2027-06-30',
      score: 80,
      sources: [REQUEST],
      parent: REQUEST,
      measures: [{ measure: 'Abandonment', target: 15, kind: 'external', must: true }],
      scope: ['Current accounts'],
      attachments: [{ label: 'Spec', url: 'https://example.com/spec.pdf' }],
      ready: ['estimated'],
    });
  });

  it('saves an empty draft (required fields are checked on Submit)', () => {
    expect(check({})).toEqual({ data: {}, errors: [] });
    expect(check({ short: '', urgency: '', due: '', owner: '', measures: [] }).data).toEqual({});
  });

  it.each([
    [{ nope: 1 }, 'nope', 'UNKNOWN_FIELD'],
    [{ short: 'x'.repeat(11) }, 'short', 'TOO_LONG'],
    [{ short: 5 }, 'short', 'WRONG_TYPE'],
    [{ urgency: 'High' }, 'urgency', 'NOT_A_CHOICE'],
    [{ goals: ['someone_elses_goal'] }, 'goals', 'NOT_A_CHOICE'],
    [{ labels: Array.from({ length: 21 }, (_, i) => `t${i}`) }, 'labels', 'TOO_MANY'],
    [{ owner: STRANGER }, 'owner', 'NOT_A_MEMBER'],
    [{ team: [MEMBER, STRANGER] }, 'team', 'NOT_A_MEMBER'],
    [{ due: '2027-02-30' }, 'due', 'NOT_A_DATE'],
    [{ due: '30/06/2027' }, 'due', 'NOT_A_DATE'],
    [{ score: 101 }, 'score', 'OUT_OF_RANGE'],
    [{ score: 1.5 }, 'score', 'NOT_A_WHOLE_NUMBER'],
    [{ score: '80' }, 'score', 'WRONG_TYPE'],
    [{ sources: [STRANGER] }, 'sources', 'NOT_LINKABLE'],
    [{ parent: [REQUEST] }, 'parent', 'WRONG_TYPE'],
    [{ measures: [{ target: 'lots' }] }, 'measures.0.target', 'WRONG_TYPE'],
    [{ measures: [{ colour: 'red' }] }, 'measures.0.colour', 'UNKNOWN_FIELD'],
    [{ measures: [{ must: 'yes' }] }, 'measures.0.must', 'WRONG_TYPE'],
    [{ scope: ['ok', 'x'.repeat(21)] }, 'scope.1', 'TOO_LONG'],
    [{ attachments: [{ url: 'javascript:alert(1)' }] }, 'attachments.0.url', 'NOT_A_LINK'],
    [{ ready: ['not_on_the_list'] }, 'ready', 'NOT_A_CHOICE'],
  ])('refuses %j', (data, field, code) => {
    expect(check(data).errors).toContainEqual({ field, code });
  });

  it('refuses data that is not an object', () => {
    expect(check([1, 2]).errors).toEqual([{ field: '', code: 'WRONG_TYPE' }]);
  });
});
