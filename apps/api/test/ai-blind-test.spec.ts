/** US-501: the blind test's anonymising, label shuffling and results. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { anonymise, assignLabels, parseScores, SCORE_HEADER, summarise, type BlindItemsFile, type DraftRecord } from '../src/ai/blind-test.js';

describe('anonymise', () => {
  it('removes emails, phone numbers, IBANs and listed names, and keeps figures', () => {
    const text = 'Ask Jane Smith (jane.smith@example.com, +44 20 7946 0958) or jean-luc martin. IBAN FR76 3000 6000 0112 3456 7890 189. Cut calls by 15% in 6 months; 01 23 45 67 89.';
    expect(anonymise(text, ['Jane Smith', 'Jean-Luc Martin'])).toBe(
      'Ask [PERSON] ([EMAIL], [PHONE]) or [PERSON]. IBAN [IBAN]. Cut calls by 15% in 6 months; [PHONE].',
    );
  });

  it('does not cut names out of other words', () => {
    expect(anonymise('Anna and Annabelle', ['Anna'])).toBe('[PERSON] and Annabelle');
  });
});

describe('labels', () => {
  it('gives each provider one label per item, shuffled, the same for the same seed', () => {
    const key = assignLabels(['i1', 'i2', 'i3', 'i4'], ['p', 'q', 'r'], 7);
    for (const labels of Object.values(key)) expect(Object.values(labels).sort()).toEqual(['p', 'q', 'r']);
    expect(assignLabels(['i1', 'i2', 'i3', 'i4'], ['p', 'q', 'r'], 7)).toEqual(key);
    const firstLabels = new Set(Object.values(key).map((l) => l.A));
    expect(firstLabels.size).toBeGreaterThan(1);
  });
});

describe('scores and results', () => {
  it('reads the sheet, skips unscored rows and refuses scores outside 1 to 5', () => {
    expect(parseScores(`${SCORE_HEADER}\ni1,A,ann,5,4,3,"good, short"\ni1,B,,,,,\n`)).toEqual([
      { itemId: 'i1', label: 'A', tester: 'ann', usefulness: 5, faithfulness: 4, language: 3 },
    ]);
    expect(() => parseScores(`${SCORE_HEADER}\ni1,A,ann,6,4,3,`)).toThrow(/1 to 5/);
    expect(() => parseScores('wrong header\n')).toThrow(/must start with/);
  });

  it('averages per provider, overall and per language, with cost per draft', () => {
    const items = [
      { id: 'e', language: 'en', code: 'BR-1', title: '', text: '' },
      { id: 'f', language: 'fr', code: 'BR-2', title: '', text: '' },
    ] as const;
    const d = (itemId: string, provider: string, label: string, costEur: number, error?: string): DraftRecord => ({
      itemId, provider, label, text: 'x', finish: 'done', inputTokens: 1, outputTokens: 1, costEur, durationMs: 2000, error,
    });
    const drafts = [d('e', 'p', 'A', 0.01), d('e', 'q', 'B', 0.02), d('f', 'p', 'B', 0.03), d('f', 'q', 'A', 0, 'TIMEOUT')];
    const scores = [
      { itemId: 'e', label: 'A', tester: 't', usefulness: 5, faithfulness: 5, language: 5 },
      { itemId: 'f', label: 'B', tester: 't', usefulness: 2, faithfulness: 2, language: 2 },
      { itemId: 'e', label: 'B', tester: 't', usefulness: 3, faithfulness: 3, language: 3 },
    ];
    const [p, q] = summarise(items, drafts, scores);
    expect(p).toMatchObject({ provider: 'p', scored: 2, overall: 3.5, overallEn: 5, overallFr: 2, avgCostEur: 0.02, avgSeconds: 2, failures: 0 });
    expect(q).toMatchObject({ provider: 'q', scored: 1, overall: 3, overallEn: 3, overallFr: null, failures: 1, avgCostEur: 0.02 });
  });
});

describe('the sample items', () => {
  it('are 20 items written for the test, 10 in English and 10 in French', () => {
    const file = JSON.parse(readFileSync(new URL('../blind-test/sample-items.json', import.meta.url), 'utf8')) as BlindItemsFile;
    expect(file.synthetic).toBe(true);
    expect(file.items.filter((i) => i.language === 'en')).toHaveLength(10);
    expect(file.items.filter((i) => i.language === 'fr')).toHaveLength(10);
  });
});
