import type { Stage } from '../access/permissions.js';
import type { FieldDefinition } from '../forms/types.js';
import type { Labels } from '../exports/labels.js';
import type { ExportItem, Language } from '../exports/model.js';
import { LATEST_TEMPLATE } from '../exports/templates/index.js';
import { fieldLines } from '../exports/templates/v1.js';
import { wordsOf } from '../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../i18n/languages.js';

/**
 * The agent hand-off package (US-520): one Markdown file that any coding
 * agent or person can start from. Its sections are fixed (brief, context,
 * requirements, data items, acceptance criteria, open questions) and every
 * field of the approved version lands in one of them, so nothing approved
 * is left out. Only approved versions go in.
 *
 * Package version 2 (release 3, US-1108): a user story's package also holds
 * its approved development plans. A layout change is a new version, kept on
 * each row; packages made before keep version 1.
 */
export const PACKAGE_VERSION = 2;

export type Section = 'brief' | 'context' | 'requirements' | 'data' | 'acceptance' | 'questions' | 'details';

/** Where each form field goes in the package; fields not named here go to "details". */
const SECTION_OF: Record<string, Section> = {
  // What is asked
  description: 'brief',
  problem: 'brief',
  desired_outcome: 'brief',
  objective: 'brief',
  business_outcome: 'brief',
  user_value: 'brief',
  statement: 'brief',
  // Why and where it fits
  current_situation: 'context',
  context: 'context',
  business_value: 'context',
  expected_value: 'context',
  capability: 'context',
  capabilities: 'context',
  actors: 'context',
  process: 'context',
  impacted_groups: 'context',
  stakeholders: 'context',
  in_scope: 'context',
  out_of_scope: 'context',
  constraints: 'context',
  assumptions: 'context',
  permissions: 'context',
  design_links: 'context',
  // What must be built
  requirements: 'requirements',
  use_cases: 'requirements',
  rules: 'requirements',
  business_rules: 'requirements',
  exceptions: 'requirements',
  nfrs: 'requirements',
  data_items: 'data',
  acceptance_criteria: 'acceptance',
  acceptance_conditions: 'acceptance',
  success_measures: 'acceptance',
  open_questions: 'questions',
};

/** Parts of the statement, printed through it; and fields that are links to parents or files. */
const LEFT_OUT = new Set(['persona', 'need', 'benefit']);
const LEFT_OUT_TYPES = new Set<FieldDefinition['type']>(['link', 'attachments']);

export interface PackageRecord {
  code: string;
  kind: string;
  title: string;
  status: string;
  description: string | null;
  mitigation: string | null;
  /** The item it was raised on, when inherited from a parent. */
  via: string | null;
}

export interface PackageInput {
  language: Language;
  project: { key: string; name: string };
  item: ExportItem;
  /** Approved parents, nearest first, and approved functional specs of the same Feature. */
  context: ExportItem[];
  records: PackageRecord[];
  /** For a user story: its approved development plans (package version 2). */
  plans?: ExportItem[];
  createdAt: Date;
  createdBy: string;
}

const WORDS: ByLanguage<Record<Section | 'intro' | 'rules' | 'about' | 'from' | 'records' | 'none' | 'approved' | 'by' | 'plan', string>> = {
  en: {
    intro: 'Hand-off package',
    about:
      'This package holds the approved content of one item, for a coding agent or a person to start from. It is a copy: the approved version in the platform stays the reference.',
    brief: 'Brief',
    context: 'Context',
    requirements: 'Requirements',
    data: 'Data items',
    acceptance: 'Acceptance criteria',
    questions: 'Open questions',
    details: 'Other details',
    rules: 'Rules for whoever starts from this package',
    from: 'From',
    records: 'Risks, dependencies and decisions',
    none: '_None._',
    approved: 'approved version',
    by: 'Made',
    plan: 'Development plan',
  },
  fr: {
    intro: 'Dossier de passation',
    about:
      'Ce dossier contient le contenu approuvé d’un élément, pour qu’un agent de développement ou une personne puisse s’en servir comme point de départ. C’est une copie : la version approuvée dans la plateforme reste la référence.',
    brief: 'Résumé',
    context: 'Contexte',
    requirements: 'Exigences',
    data: 'Données',
    acceptance: 'Critères d’acceptation',
    questions: 'Questions ouvertes',
    details: 'Autres détails',
    rules: 'Règles pour qui part de ce dossier',
    from: 'Issu de',
    records: 'Risques, dépendances et décisions',
    none: '_Aucun._',
    approved: 'version approuvée',
    by: 'Créé',
    plan: 'Plan de développement',
  },
  ...wordsOf((w) => w.handoff),
};

const RULES: ByLanguage<string[]> = {
  en: [
    'Build only what the approved content above asks for. Anything else is a change to agree with the item owner first.',
    'Open questions are not answered yet: do not guess an answer; ask the item owner.',
    'Each acceptance criterion should be covered by a test, and the code should name the item code above (for example in the branch or the pull request).',
    'This package does not allow publishing, merging or deploying: those are separate decisions taken by people with that right.',
  ],
  fr: [
    'Ne réalisez que ce que demande le contenu approuvé ci-dessus. Tout le reste est un changement à convenir d’abord avec le responsable de l’élément.',
    'Les questions ouvertes n’ont pas encore de réponse : n’en inventez pas ; demandez au responsable de l’élément.',
    'Chaque critère d’acceptation doit être couvert par un test, et le code doit citer le code de l’élément ci-dessus (par exemple dans la branche ou la pull request).',
    'Ce dossier ne permet ni de publier, ni de fusionner, ni de déployer : ce sont des décisions séparées, prises par les personnes qui en ont le droit.',
  ],
  ...wordsOf((w) => w.handoffRules),
};

const SECTIONS: Section[] = ['brief', 'context', 'requirements', 'data', 'acceptance', 'questions', 'details'];
const line = (s: string) => s.replace(/\r?\n+/g, ' ').trim();
const day = (d: Date) => d.toISOString().slice(0, 10);
const minute = (d: Date) => `${day(d)} ${d.toISOString().slice(11, 16)} UTC`;

export function sectionOf(field: FieldDefinition): Section | null {
  if (LEFT_OUT.has(field.key) || LEFT_OUT_TYPES.has(field.type)) return null;
  return SECTION_OF[field.key] ?? 'details';
}

/** The package file. The same input gives the same bytes. */
export function renderPackage(input: PackageInput): string {
  const w = inLanguage(WORDS, input.language);
  const labels = inLanguage(LATEST_TEMPLATE.labels, input.language);
  const exportWords = inLanguage(LATEST_TEMPLATE.words, input.language);
  const { item } = input;
  const stageName = (stage: Stage) => labels.forms[stage]?.title ?? stage;
  const out: string[] = [];

  out.push(`# ${item.code} ${line(item.title)}`, '');
  out.push(
    `${w.intro} · ${input.project.key} ${line(input.project.name)} · ${stageName(item.stage)} · ${w.approved} ${item.version.number}`,
    '',
    `${w.by} ${minute(input.createdAt)}, ${input.createdBy}`,
    '',
    `> ${w.about}`,
  );

  const bySection = new Map<Section, string[]>(SECTIONS.map((s) => [s, []]));
  for (const field of item.form.fields) {
    const section = sectionOf(field);
    if (!section) continue;
    const lines = fieldLines(field, item.version.data[field.key], item, labels, exportWords);
    if (!lines.length) continue;
    bySection.get(section)!.push('', `### ${fieldLabel(labels, item.form.key, field.key)}`, '', ...lines);
  }

  // The approved parents and specs, nearest first: their brief goes to the
  // context, their requirements, data items and open questions to those
  // sections, each under the item it comes from.
  const own = new Map(SECTIONS.map((sec) => [sec, bySection.get(sec)!]));
  const fromParents = new Map<Section, string[]>(SECTIONS.map((sec) => [sec, []]));
  for (const p of input.context) {
    const heading = `### ${w.from} ${p.code} ${line(p.title)} (${stageName(p.stage)}, ${w.approved} ${p.version.number})`;
    const parts = new Map<Section, string[]>();
    for (const field of p.form.fields) {
      const section = sectionOf(field);
      if (section !== 'brief' && section !== 'requirements' && section !== 'data' && section !== 'questions') continue;
      const lines = fieldLines(field, p.version.data[field.key], p, labels, exportWords);
      if (!lines.length) continue;
      const target = section === 'brief' ? 'context' : section;
      parts.set(target, [...(parts.get(target) ?? []), '', `**${fieldLabel(labels, p.form.key, field.key)}**`, '', ...lines]);
    }
    for (const [section, lines] of parts) fromParents.get(section)!.push('', heading, ...lines);
  }
  for (const section of SECTIONS) bySection.set(section, [...own.get(section)!, ...fromParents.get(section)!]);
  // In the context, what the parents say comes before the item's own scope.
  bySection.set('context', [...fromParents.get('context')!, ...own.get('context')!]);
  if (input.records.length) {
    bySection.get('context')!.push(
      '',
      `### ${w.records}`,
      '',
      ...input.records.map(
        (r) =>
          `- ${r.code} ${line(r.title)} (${r.kind}, ${r.status}${r.via ? `, ${w.from.toLowerCase()} ${r.via}` : ''})` +
          (r.description ? `: ${line(r.description)}` : '') +
          (r.mitigation ? ` / ${line(r.mitigation)}` : ''),
      ),
    );
  }

  for (const section of SECTIONS) {
    const body = bySection.get(section)!;
    if (section === 'details' && !body.length) continue;
    out.push('', `## ${w[section]}`);
    out.push(...(body.length ? body : ['', w.none]));
    // US-1108: how the story is built, after what it must do.
    if (section === 'acceptance' && input.plans) out.push('', `## ${w.plan}`, ...planLines(input.plans, w, labels, exportWords, stageName));
  }
  out.push('', `## ${w.rules}`, '', ...inLanguage(RULES, input.language).map((r) => `- ${r}`));
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** Each approved plan with all its fields, under the plan it comes from. */
function planLines(plans: ExportItem[], w: (typeof WORDS)['en'], labels: Labels, exportWords: (typeof LATEST_TEMPLATE.words)['en'], stageName: (s: Stage) => string) {
  if (!plans.length) return ['', w.none];
  const out: string[] = [];
  for (const p of plans) {
    out.push('', `### ${w.from} ${p.code} ${line(p.title)} (${stageName(p.stage)}, ${w.approved} ${p.version.number})`);
    for (const field of p.form.fields) {
      if (!sectionOf(field)) continue;
      const lines = fieldLines(field, p.version.data[field.key], p, labels, exportWords);
      if (lines.length) out.push('', `**${fieldLabel(labels, p.form.key, field.key)}**`, '', ...lines);
    }
  }
  return out;
}

function fieldLabel(labels: Labels, form: string, key: string) {
  return labels.forms[form]?.fields[key]?.label || key;
}

