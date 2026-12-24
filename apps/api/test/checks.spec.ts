/** US-209 and US-210: checks on Submit are data, and every kind works. */
import { describe, expect, it } from 'vitest';
import { runChecks, type CheckContext, type CheckDefinition, type Condition } from '../src/forms/checks.js';
import { BUSINESS_REQUEST_V1 } from '../src/forms/definitions/business-request.js';
import { allForms } from '../src/forms/registry.js';
import type { FormDefinition } from '../src/forms/types.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const LEFT = '33333333-3333-4333-8333-333333333333';
const EPIC_OK = '44444444-4444-4444-8444-444444444444';
const EPIC_DRAFT = '55555555-5555-4555-8555-555555555555';
const TODAY = new Date('2027-01-10T15:00:00Z');

function context(data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext {
  return {
    data,
    ownerId: OWNER,
    activeMembers: new Set([OWNER, MEMBER]),
    linkedStatus: new Map([
      [EPIC_OK, 'approved'],
      [EPIC_DRAFT, 'draft'],
    ]),
    tenantLists: { strategic_goals: [], definition_of_ready: ['estimated', 'fits_sprint'] },
    today: TODAY,
    ...extra,
  };
}

/** A form in the style of stages 2 to 5, with one check per condition kind. */
function formWith(...when: Condition[]): FormDefinition {
  return {
    key: 'feature',
    version: 99,
    codePrefix: 'FE',
    fields: [
      { key: 'summary', type: 'long_text' },
      { key: 'sponsor', type: 'person' },
      { key: 'capabilities', type: 'list' },
      { key: 'size', type: 'choice', choices: { list: 'size' } },
      { key: 'epic', type: 'link', target: 'epic', many: false },
      { key: 'due', type: 'date' },
      {
        key: 'questions',
        type: 'repeatable',
        columns: [
          { key: 'question', type: 'short_text' },
          { key: 'blocking', type: 'boolean' },
          { key: 'state', type: 'choice', choices: { list: 'question_state' } },
        ],
      },
      { key: 'actors', type: 'repeatable', columns: [{ key: 'name', type: 'short_text' }] },
      { key: 'permissions', type: 'repeatable', columns: [{ key: 'actor', type: 'short_text' }] },
      {
        key: 'criteria',
        type: 'repeatable',
        columns: [
          { key: 'given', type: 'short_text' },
          { key: 'when', type: 'short_text' },
          { key: 'then', type: 'short_text' },
        ],
      },
      { key: 'ready', type: 'checklist', items: { tenantList: 'definition_of_ready' } },
    ],
    checks: [{ id: 'x', severity: 'warning', field: 'summary', when }],
  };
}

const fires = (when: Condition[], data: Record<string, unknown>, extra?: Partial<CheckContext>) =>
  runChecks(formWith(...when), context(data, extra)).some((f) => f.check === 'x');

describe('check conditions', () => {
  it('empty', () => {
    expect(fires([{ empty: 'summary' }], {})).toBe(true);
    expect(fires([{ empty: 'summary' }], { summary: 'x' })).toBe(false);
    expect(fires([{ empty: 'capabilities' }], { capabilities: [] })).toBe(true);
  });

  it('shorterThan ignores an empty field, which "required" reports instead', () => {
    const when: Condition[] = [{ shorterThan: 'summary', min: 50 }];
    expect(fires(when, { summary: 'see attached' })).toBe(true);
    expect(fires(when, { summary: 'x'.repeat(50) })).toBe(false);
    expect(fires(when, { summary: '   ' })).toBe(false);
  });

  it('noNumber', () => {
    expect(fires([{ noNumber: 'summary' }], { summary: 'Faster onboarding' })).toBe(true);
    expect(fires([{ noNumber: 'summary' }], { summary: 'Onboarding in 5 minutes' })).toBe(false);
    expect(fires([{ noNumber: 'summary' }], {})).toBe(true);
  });

  it('dateWithinDays counts whole days from today, past dates included', () => {
    const when: Condition[] = [{ dateWithinDays: 'due', days: 30 }];
    expect(fires(when, { due: '2027-02-08' })).toBe(true); // 29 days
    expect(fires(when, { due: '2027-02-09' })).toBe(false); // 30 days
    expect(fires(when, { due: '2026-12-01' })).toBe(true);
    expect(fires(when, {})).toBe(false);
  });

  it('notActiveMember', () => {
    expect(fires([{ notActiveMember: 'sponsor' }], { sponsor: LEFT })).toBe(true);
    expect(fires([{ notActiveMember: 'sponsor' }], { sponsor: MEMBER })).toBe(false);
    expect(fires([{ notActiveMember: 'sponsor' }], {})).toBe(false);
  });

  it('linkedNotApproved', () => {
    expect(fires([{ linkedNotApproved: 'epic' }], { epic: EPIC_DRAFT })).toBe(true);
    expect(fires([{ linkedNotApproved: 'epic' }], { epic: EPIC_OK })).toBe(false);
    expect(fires([{ linkedNotApproved: 'epic' }], { epic: [EPIC_OK, EPIC_DRAFT] })).toBe(true);
    expect(fires([{ linkedNotApproved: 'epic' }], {})).toBe(false);
  });

  it('sameValue with $owner: the sponsor is the author', () => {
    expect(fires([{ sameValue: ['sponsor', '$owner'] }], { sponsor: OWNER })).toBe(true);
    expect(fires([{ sameValue: ['sponsor', '$owner'] }], { sponsor: MEMBER })).toBe(false);
  });

  it('moreThan: more than 10 capabilities', () => {
    const when: Condition[] = [{ moreThan: 'capabilities', max: 10 }];
    expect(fires(when, { capabilities: Array.from({ length: 11 }, (_, i) => `c${i}`) })).toBe(true);
    expect(fires(when, { capabilities: Array.from({ length: 10 }, (_, i) => `c${i}`) })).toBe(false);
  });

  it('valueIn: size XL', () => {
    expect(fires([{ valueIn: 'size', values: ['xl'] }], { size: 'xl' })).toBe(true);
    expect(fires([{ valueIn: 'size', values: ['xl'] }], { size: 'm' })).toBe(false);
  });

  it('anyRow: an open blocking question', () => {
    const when: Condition[] = [
      { anyRow: 'questions', where: [{ equals: 'blocking', value: true }, { equals: 'state', value: 'open' }] },
    ];
    expect(fires(when, { questions: [{ question: 'KYC?', blocking: true, state: 'open' }] })).toBe(true);
    expect(fires(when, { questions: [{ question: 'KYC?', blocking: true, state: 'answered' }] })).toBe(false);
    expect(fires(when, { questions: [{ question: 'KYC?', blocking: false, state: 'open' }] })).toBe(false);
  });

  it('anyRow partly: a half-written Given/When/Then', () => {
    const when: Condition[] = [{ anyRow: 'criteria', where: [{ partly: ['given', 'when', 'then'] }] }];
    expect(fires(when, { criteria: [{ given: 'a customer', when: 'they sign', then: '' }] })).toBe(true);
    expect(fires(when, { criteria: [{ given: 'a', when: 'b', then: 'c' }] })).toBe(false);
    expect(fires(when, { criteria: [{}] })).toBe(false);
  });

  it('anyRow empty column', () => {
    expect(fires([{ anyRow: 'actors', where: [{ empty: 'name' }] }], { actors: [{ name: '' }] })).toBe(true);
  });

  it('columnNotIn: a permission for an actor not listed, ignoring case and spaces', () => {
    const when: Condition[] = [
      { columnNotIn: { field: 'permissions', column: 'actor' }, source: { field: 'actors', column: 'name' } },
    ];
    const actors = [{ name: 'Customer' }, { name: 'Advisor' }];
    expect(fires(when, { actors, permissions: [{ actor: ' customer ' }] })).toBe(false);
    expect(fires(when, { actors, permissions: [{ actor: 'Auditor' }] })).toBe(true);
    expect(fires(when, { actors, permissions: [{ actor: '' }] })).toBe(false);
  });

  it('checklistIncomplete uses the company list the field ticks from', () => {
    const when: Condition[] = [{ checklistIncomplete: 'ready' }];
    expect(fires(when, { ready: ['estimated'] })).toBe(true);
    expect(fires(when, { ready: ['estimated', 'fits_sprint'] })).toBe(false);
    expect(fires(when, { ready: [] }, { tenantLists: { strategic_goals: [], definition_of_ready: [] } })).toBe(false);
  });

  it('needs every condition to hold', () => {
    expect(fires([{ empty: 'summary' }, { valueIn: 'size', values: ['xl'] }], { size: 'm' })).toBe(false);
    expect(fires([{ empty: 'summary' }, { valueIn: 'size', values: ['xl'] }], { size: 'xl' })).toBe(true);
  });
});

describe('business request checks', () => {
  const complete = {
    description: 'Open an account from the phone.',
    problem: 'New customers wait five days and visit a branch to open an account today.',
    current_situation: 'Paper forms in branches.',
    desired_outcome: 'Accounts opened in under 10 minutes.',
    success_measures: [{ measure: 'Time to open', today: '5 days', target: '10 min' }],
    business_value: 'More customers.',
    impacted_groups: [{ group: 'New customers' }],
    in_scope: ['Mobile app'],
    urgency: 'medium',
    requester: MEMBER,
    business_owner: MEMBER,
    requested_by: '2027-06-01',
  };
  const run = (data: Record<string, unknown>, extra?: Partial<CheckContext>) =>
    runChecks(BUSINESS_REQUEST_V1, context(data, extra)).map((f) => `${f.severity}:${f.check}:${f.field}`);

  it('a complete request passes', () => {
    expect(run(complete)).toEqual([]);
  });

  it('reports each empty required field, in form order', () => {
    expect(run({})).toEqual(
      ['description', 'problem', 'current_situation', 'desired_outcome', 'business_value', 'impacted_groups', 'in_scope', 'urgency', 'requester', 'business_owner'].map(
        (f) => `error:required:${f}`,
      ).concat('warning:no_measurable_outcome:success_measures'),
    );
  });

  it('asks for a reason only when urgency is high or critical', () => {
    expect(run({ ...complete, urgency: 'high' })).toEqual(['error:required:urgency_reason']);
    expect(run({ ...complete, urgency: 'high', urgency_reason: 'Regulator deadline' })).toEqual([]);
  });

  it('errors before warnings', () => {
    expect(
      run({ ...complete, problem: 'urgent', success_measures: [], desired_outcome: 'Happier customers', requested_by: '2027-01-20' }, {
        activeMembers: new Set([OWNER]),
      }),
    ).toEqual([
      'error:problem_too_short:problem',
      'error:business_owner_inactive:business_owner',
      'warning:no_measurable_outcome:success_measures',
      'warning:date_soon:requested_by',
    ]);
  });

  it('no success measure is fine when the outcome has a number', () => {
    expect(run({ ...complete, success_measures: [] })).toEqual([]);
  });
});

describe('declared checks', () => {
  it('point to fields of their form, with unique ids', () => {
    for (const form of allForms()) {
      const keys = new Set(form.fields.map((f) => f.key));
      // "@<source>": the choices a table column offers from other items.
      for (const f of form.fields) {
        if (f.type !== 'repeatable') continue;
        for (const c of f.columns) if ((c.type === 'choice' || c.type === 'multi_choice') && 'derived' in c.choices) keys.add(`@${c.choices.derived}`);
      }
      // Sources only checks read, all loaded with the form's options (the merged pull requests).
      if (form.key === 'implementation') ['@plan_merged_pull_requests', '@plan_merged_pull_requests_ci_not_passed'].forEach((k) => keys.add(k));
      if (form.key === 'acceptance_release') ['@release_open_defect_features', '@release_stories_without_implementation'].forEach((k) => keys.add(k));
      const ids = (form.checks ?? []).map((c: CheckDefinition) => c.id);
      expect(new Set(ids).size, form.key).toBe(ids.length);
      for (const check of form.checks ?? []) {
        expect(keys.has(check.field), `${form.key}.${check.id}`).toBe(true);
        for (const ref of references(check.when)) expect(ref === '$owner' || keys.has(ref), `${check.id}: ${ref}`).toBe(true);
      }
    }
  });
});

function references(when: Condition[]): string[] {
  return when.flatMap((c) => {
    if ('sameValue' in c) return c.sameValue;
    if ('columnNotIn' in c) return [c.columnNotIn.field, c.source.field];
    if ('anyRow' in c) return [c.anyRow];
    if ('checklistUnexplained' in c) return [c.checklistUnexplained, c.reasons.field];
    if ('shareBelow' in c) return [c.source, c.table.field];
    if ('valueIn' in c) return [c.valueIn];
    if ('moreThan' in c) return [c.moreThan];
    if ('shorterThan' in c) return [c.shorterThan];
    if ('dateWithinDays' in c) return [c.dateWithinDays];
    return Object.values(c).filter((v): v is string => typeof v === 'string');
  });
}
