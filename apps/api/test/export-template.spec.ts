/**
 * US-417: export templates are versioned. The latest template carries the
 * app's current words; every template writes the same file for the same
 * input, so an export can be produced again identically.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allForms } from '../src/forms/registry.js';
import { extractLabels } from '../src/exports/labels.js';
import type { ExportInput, ExportItem } from '../src/exports/model.js';
import { LATEST_TEMPLATE, TEMPLATES, templateVersion } from '../src/exports/templates/index.js';
import { USER_STORY_V1 } from '../src/forms/definitions/user-story.js';

const i18n = join(import.meta.dirname, '..', '..', 'web', 'public', 'i18n');
const read = (lang: string) => JSON.parse(readFileSync(join(i18n, `${lang}.json`), 'utf8'));

describe('export templates (US-417)', () => {
  it('numbers versions 1, 2, 3... in order', () => {
    expect(TEMPLATES.map((t) => t.version)).toEqual(TEMPLATES.map((_, i) => i + 1));
    expect(templateVersion(1)).toBe(TEMPLATES[0]);
  });

  it('the latest template has the words the app shows today', () => {
    // When this fails, the app's form words changed: run
    // `npm run export:template -w apps/api` to add a new template version,
    // so exports made earlier keep their own words.
    expect(LATEST_TEMPLATE.labels).toEqual({ en: extractLabels(read('en')), fr: extractLabels(read('fr')) });
  });

  it.each(TEMPLATES.flatMap((t) => (['en', 'fr'] as const).map((lang) => [t.version, lang, t] as const)))(
    'template %s in %s names every field of every form it knows',
    (_v, lang, template) => {
      const labels = template.labels[lang];
      // A form, or a form version with new fields, added later is exported with a
      // later template; the latest knows every version of every form.
      const forms = template === LATEST_TEMPLATE ? allForms() : allForms().filter((f) => labels.forms[f.key] && f.version === 1);
      expect(forms.length).toBeGreaterThan(0);
      const missing = forms.flatMap((f) => f.fields.filter((field) => !labels.forms[f.key]?.fields[field.key]?.label).map((field) => `${f.key}.${field.key}`));
      expect(missing).toEqual([]);
    },
  );
});

const story: ExportItem = {
  code: 'US-0007',
  title: 'Scan my ID | card',
  stage: 'user_story',
  form: USER_STORY_V1,
  version: {
    number: 2,
    status: 'approved',
    contentLanguage: 'en',
    data: {
      parent_feature: '11111111-1111-4111-8111-111111111111',
      requirements: ['FS-0001/FR-01'],
      persona: 'new customer',
      need: 'to scan my ID card',
      benefit: 'I open an account in minutes',
      acceptance_criteria: [{ given: 'a valid card', when: 'I scan it', then: 'my name | birth date fill in' }],
      priority: '2',
      ready_checklist: ['clear_user_benefit'],
      business_analyst: '22222222-2222-4222-8222-222222222222',
      attachments: [{ label: 'Mock-up', url: 'https://example.test/mock' }],
    },
    tags: ['kyc'],
    lists: { strategic_goals: [], definition_of_ready: [{ key: 'clear_user_benefit' }, { key: 'estimated' }] },
    submittedAt: new Date('2026-12-20T09:00:00Z'),
    decidedAt: new Date('2026-12-21T10:00:00Z'),
  },
  ownerName: 'Paula Owner',
  contributorNames: [],
  approvals: [{ name: 'Olga Approver', decidedAt: new Date('2026-12-21T10:00:00Z') }],
  people: { '22222222-2222-4222-8222-222222222222': 'Bea Analyst' },
  linked: { '11111111-1111-4111-8111-111111111111': { code: 'FE-0003', title: 'Identity check' } },
  files: {},
};

const input = (language: 'en' | 'fr'): ExportInput => ({
  scope: 'item',
  stage: 'user_story',
  language,
  approvedOnly: false,
  project: { key: 'MOB', name: 'Mobile onboarding' },
  exportedAt: new Date('2026-12-21T15:30:00Z'),
  exportedBy: 'Paula Owner',
  items: [story],
});

describe('template 1', () => {
  const t = templateVersion(1)!;

  it('states project, item, version, languages, date and approval status (US-415)', () => {
    const md = t.render(input('en'), t);
    expect(md).toContain('# US-0007 Scan my ID | card');
    expect(md).toContain('| Project | MOB Mobile onboarding |');
    expect(md).toContain('| Item | US-0007 Scan my ID \\| card |');
    expect(md).toContain('| Version | 2 |');
    expect(md).toContain('| Approval status | Approved · Decided 2026-12-21 · Approved by Olga Approver (2026-12-21) |');
    expect(md).toContain('| Written in | English |');
    expect(md).toContain('| Document language | English |');
    expect(md).toContain('| Exported | 2026-12-21 15:30 UTC, Paula Owner |');
    expect(md).toContain('| Export template | 1 |');
  });

  it('writes each kind of value readably', () => {
    const md = t.render(input('en'), t);
    expect(md).toContain('## Parent Feature\n\nFE-0003 Identity check');
    expect(md).toContain('As a new customer, I want to scan my ID card so that I open an account in minutes.');
    expect(md).toContain('| a valid card | I scan it | my name \\| birth date fill in |  |');
    expect(md).toContain('## Priority\n\n2 High');
    expect(md).toContain('- [x] The story has a clear user and benefit\n- [ ] The team has estimated it');
    expect(md).toContain('## Business Analyst\n\nBea Analyst');
    expect(md).toContain('- [Mock-up](https://example.test/mock)');
    expect(md).toContain('## Iteration\n\n_Not filled in_');
  });

  it('writes the document in French when asked (US-416)', () => {
    const md = t.render(input('fr'), t);
    expect(md).toContain('| Projet | MOB Mobile onboarding |');
    expect(md).toContain('| Langue du document | Français |');
    expect(md).toContain('| Rédigé en | Anglais |');
    expect(md).toContain('Approuvé');
  });

  it('gives the same file for the same input', () => {
    expect(t.render(input('fr'), t)).toBe(t.render(input('fr'), t));
  });
});
