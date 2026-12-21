/** US-301, US-303: who is asked to approve, and nobody approves their own work. */
import { describe, expect, it } from 'vitest';
import { resolveApprovers, type Member, type StepRule } from '../src/approvals/resolve.js';

const step = (over: Partial<StepRule>): StepRule => ({
  position: 1,
  role: 'product_owner',
  userId: null,
  everyone: false,
  minCount: 1,
  afterPrevious: false,
  standInRole: null,
  standInUserId: null,
  ...over,
});
const m = (userId: string, ...roles: string[]): Member => ({ userId, displayName: userId.toUpperCase(), roles });

const PO = m('paula', 'product_owner');
const PO2 = m('pierre', 'product_owner');
const SPONSOR = m('sam', 'sponsor');
const BA = m('bea', 'business_analyst');
const SA = m('sara', 'solution_architect');
const SA2 = m('simon', 'solution_architect');

const names = (r: ReturnType<typeof resolveApprovers>) => r.steps.map((s) => s.approvers.map((a) => (a.standIn ? `${a.userId}*` : a.userId)));

describe('resolving approvers', () => {
  it('asks the role holders of each step', () => {
    const r = resolveApprovers([step({})], [PO, PO2, BA], ['bea']);
    expect(names(r)).toEqual([['paula', 'pierre']]);
    expect(r.problems).toEqual([]);
  });

  it('never asks the owner or an editor of the version, even with the role', () => {
    const r = resolveApprovers([step({})], [PO, PO2], ['paula']);
    expect(names(r)).toEqual([['pierre']]);
  });

  it('asks the stand-in when the only approver is the author', () => {
    const r = resolveApprovers([step({ standInRole: 'sponsor' })], [PO, SPONSOR], ['paula']);
    expect(names(r)).toEqual([['sam*']]);
    expect(r.problems).toEqual([]);
  });

  it('does not ask the stand-in when the step has enough people', () => {
    const r = resolveApprovers([step({ standInRole: 'sponsor' })], [PO, PO2, SPONSOR], ['paula']);
    expect(names(r)).toEqual([['pierre']]);
  });

  it('the stand-in never approves their own work either', () => {
    const r = resolveApprovers([step({ standInRole: 'sponsor' })], [m('paula', 'product_owner', 'sponsor')], ['paula']);
    expect(r.problems).toEqual([{ position: 1, role: 'product_owner', userId: null, reason: 'ONLY_AUTHORS' }]);
  });

  it('reports a role nobody on the project holds (decision 3)', () => {
    const r = resolveApprovers([step({}), step({ position: 2, role: 'solution_architect' })], [PO, BA], ['bea']);
    expect(r.problems).toEqual([{ position: 2, role: 'solution_architect', userId: null, reason: 'NOBODY' }]);
  });

  it('"at least 2" needs two eligible people', () => {
    const r = resolveApprovers([step({ role: 'solution_architect', minCount: 2 })], [SA, SA2], ['simon']);
    expect(r.problems).toEqual([{ position: 1, role: 'solution_architect', userId: null, reason: 'NOT_ENOUGH', needed: 2, found: 1 }]);
    expect(resolveApprovers([step({ role: 'solution_architect', minCount: 2 })], [SA, SA2], []).problems).toEqual([]);
  });

  it('"everyone" means every eligible holder', () => {
    const r = resolveApprovers([step({ everyone: true })], [PO, PO2, m('pia', 'product_owner')], ['pia']);
    expect(r.steps[0]).toMatchObject({ needed: 2 });
    expect(names(r)).toEqual([['paula', 'pierre']]);
  });

  it('a named person, who left the project, can not approve', () => {
    expect(names(resolveApprovers([step({ role: null, userId: 'sam' })], [SPONSOR], []))).toEqual([['sam']]);
    expect(resolveApprovers([step({ role: null, userId: 'sam' })], [PO], []).problems[0]).toMatchObject({ reason: 'NOBODY', userId: 'sam' });
  });

  it('keeps the steps in order with their parallel or sequence setting', () => {
    const r = resolveApprovers(
      [step({ position: 2, role: 'solution_architect', afterPrevious: true }), step({})],
      [PO, SA],
      [],
    );
    expect(r.steps.map((s) => [s.position, s.afterPrevious])).toEqual([
      [1, false],
      [2, true],
    ]);
  });
});
