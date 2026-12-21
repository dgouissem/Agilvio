import { describe, expect, it } from 'vitest';
import en from '../../../../public/i18n/en.json';
import fr from '../../../../public/i18n/fr.json';
import type { RuleStep } from '../../core/approvals.api';
import { ruleSentence } from './rule-sentence';

function translator(lang: 'en' | 'fr') {
  const entries: Record<string, unknown> = lang === 'en' ? en : fr;
  return (key: string, params: Record<string, unknown> = {}) => {
    const value = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], entries);
    if (typeof value !== 'string') throw new Error(`missing ${key}`);
    return value.replace(/{{\s*(\w+)\s*}}/g, (_, name) => String(params[name]));
  };
}

const step = (over: Partial<RuleStep>): RuleStep => ({
  role: 'product_owner',
  userId: null,
  everyone: false,
  minCount: 1,
  afterPrevious: false,
  standInRole: null,
  standInUserId: null,
  ...over,
});

describe('rules in plain sentences (US-306)', () => {
  it('reads the default Feature rule in English and French', () => {
    const steps = [step({ standInRole: 'sponsor' })];
    expect(ruleSentence(translator('en'), 'feature', steps, {})).toBe('Feature: approved by Product Owner. If they wrote it, Sponsor approves instead.');
    expect(ruleSentence(translator('fr'), 'feature', steps, {})).toContain('Feature : approbation par Product Owner.');
  });

  it('says how many, in what order, and names people', () => {
    const steps = [
      step({}),
      step({ role: 'solution_architect', minCount: 2 }),
      step({ role: null, userId: 'u1', afterPrevious: true }),
      step({ role: 'tech_lead', everyone: true, afterPrevious: true }),
    ];
    expect(ruleSentence(translator('en'), 'functional_spec', steps, { u1: 'Paula' })).toBe(
      'Functional specification: approved by Product Owner. At the same time: 2 people with the role Solution Architect. Then: Paula. Then: everyone with the role Tech Lead.',
    );
  });
});
