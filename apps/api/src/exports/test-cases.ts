/**
 * US-1207: TEST_CASES.md, the approved test cases of a Feature as one
 * Markdown file for GitHub (decision Q4: test cases live in the platform
 * and GitHub). Same input, same file: no clock is read here.
 */
import type { Labels } from './labels.js';
import type { Language } from './model.js';
import { wordsOf } from '../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../i18n/languages.js';

type Data = Record<string, unknown>;

const WORDS: ByLanguage<{ title: string; from: string; criteria: string; none: string; yes: string; no: string }> = {
  en: {
    title: 'Test cases',
    from: 'Approved version {{version}} of {{code}} "{{strategy}}", approved on {{date}}.',
    criteria: 'Acceptance criteria',
    none: 'No test cases.',
    yes: 'Yes',
    no: 'No',
  },
  fr: {
    title: 'Cas de test',
    from: 'Version approuvée {{version}} de {{code}} « {{strategy}} », approuvée le {{date}}.',
    criteria: 'Critères d’acceptation',
    none: 'Aucun cas de test.',
    yes: 'Oui',
    no: 'Non',
  },
  ...wordsOf((w) => w.testCases),
};

export interface TestCasesInput {
  language: Language;
  labels: Labels;
  feature: { code: string; title: string };
  strategy: { code: string; title: string; version: number; approvedAt: Date; data: Data };
  /** The text of each criterion a case names ("US-0001/AC-2"), from the approved stories. */
  criteria: Record<string, string>;
}

export function renderTestCases(input: TestCasesInput): string {
  const w = inLanguage(WORDS, input.language);
  const form = input.labels.forms.test_strategy;
  const col = (k: string) => form?.fields.test_cases?.columns?.[k] ?? k;
  const choice = (list: string, v: unknown) => (typeof v === 'string' && v ? (input.labels.choices[list]?.[v] ?? v) : '');
  const date = input.strategy.approvedAt.toISOString().slice(0, 10);
  const out = [
    `# ${w.title}: ${input.feature.code} ${oneLine(input.feature.title)}`,
    '',
    fill(w.from, { version: String(input.strategy.version), code: input.strategy.code, strategy: oneLine(input.strategy.title), date }),
    '',
  ];
  const cases = rows(input.strategy.data.test_cases);
  if (!cases.length) out.push(w.none, '');
  for (const c of cases) {
    out.push(`## ${text(c.id)} ${oneLine(text(c.title))}`.trimEnd(), '');
    const criterion = text(c.criterion);
    const facts: [string, string][] = [
      [col('story'), text(c.story)],
      [col('criterion'), criterion ? `${criterion}${input.criteria[criterion] ? `: ${oneLine(input.criteria[criterion])}` : ''}` : ''],
      [col('kind'), choice('test_case_kind', c.kind)],
      [col('priority'), choice('priority', c.priority)],
      [col('automate'), c.automate === true ? w.yes : c.automate === false ? w.no : ''],
    ];
    for (const [label, value] of facts) if (value) out.push(`- **${label}:** ${value}`);
    out.push('');
    for (const key of ['steps', 'expected']) {
      const value = text(c[key]);
      if (value) out.push(`### ${col(key)}`, '', value, '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}

function fill(s: string, v: Record<string, string>) {
  return s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => v[k] ?? '');
}

function oneLine(s: string) {
  return s.replace(/\s+/g, ' ').trim();
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
