import { identityTag, type ApprovedItem } from '../project-tools/connector.js';
import { coveredSections } from '../project-tools/covered.js';
import { bulletList, doc, EM, heading, inline, linkTo, paragraph, STRONG, type AdfDoc, type AdfNode } from './adf.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../../i18n/languages.js';
import { ticketLabels } from '../project-tools/ticket-labels.js';

/**
 * US-1905: what an approved item looks like in Jira. Jira has no standard
 * field for acceptance criteria, so they are part of the description.
 */
export interface JiraContent {
  summary: string;
  description: AdfDoc;
  labels: string[];
  /** 1 to 4, as on the platform; the project's mapping says which Jira priority that is. */
  priority: number | null;
}

type Data = Record<string, unknown>;

/** Sections of the description, in reading order, per stage. */
const SECTIONS: Record<ApprovedItem['stage'], string[]> = {
  epic: ['objective', 'business_outcome', 'expected_value', 'in_scope', 'out_of_scope', 'capabilities', 'assumptions'],
  feature: ['description', 'user_value', 'in_scope', 'out_of_scope', 'business_rules', 'acceptance_conditions'],
  user_story: ['statement', 'description', 'acceptance_criteria'],
};

const WORDS: ByLanguage<{ footer: string; given: string; when: string; then: string }> = {
  en: {
    footer: 'From the Delivery Platform: {{code}} version {{version}}, approved. Change it there: edits made here to this text come back as a proposal.',
    given: 'Given',
    when: 'when',
    then: 'then',
  },
  fr: {
    footer: 'Depuis la Delivery Platform : {{code}} version {{version}}, approuvée. Modifiez-la là-bas : les modifications de ce texte faites ici reviennent comme une proposition.',
    given: 'Étant donné',
    when: 'quand',
    then: 'alors',
  },
  ...wordsOf((w) => w.ticket),
};

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function statement(item: ApprovedItem) {
  const [persona, need, benefit] = ['persona', 'need', 'benefit'].map((k) => str(item.data[k]));
  if (!persona && !need && !benefit) return '';
  // Functions, so that a "$&" typed by a person is not read as a replacement pattern.
  return ticketLabels(item.language).statement
    .replace('{{persona}}', () => persona || '…')
    .replace('{{need}}', () => need || '…')
    .replace('{{benefit}}', () => benefit || '…');
}

/** One acceptance criterion: Given, when, then in bold, or the free text; both when both are filled in. */
function criterion(row: unknown, language: ApprovedItem['language']): AdfNode[] {
  const r = (row && typeof row === 'object' ? row : {}) as Data;
  const w = inLanguage(WORDS, language);
  const parts = (['given', 'when', 'then'] as const).filter((k) => str(r[k]));
  const nodes = parts.flatMap((k, i) => [...(i ? inline(' ') : []), ...inline(w[k], [STRONG]), ...inline(` ${str(r[k])}`)]);
  const free = str(r.text);
  return [...nodes, ...(nodes.length && free ? [{ type: 'hardBreak' }] : []), ...inline(free)];
}

function section(item: ApprovedItem, key: string): AdfNode[] {
  if (key === 'statement') {
    // The story itself needs no heading.
    const s = statement(item);
    return s ? [paragraph(inline(s))] : [];
  }
  const value = item.data[key];
  let body: AdfNode[] = [];
  if (Array.isArray(value)) {
    const items = value.map((v) => (key === 'acceptance_criteria' ? criterion(v, item.language) : inline(str(v)))).filter((i) => i.length);
    if (items.length) body = [bulletList(items)];
  } else if (str(value)) {
    body = [paragraph(inline(str(value)))];
  }
  return body.length ? [heading(3, ticketLabels(item.language).forms[item.stage]?.fields[key]?.label ?? key), ...body] : [];
}

/** F21.2: requirements and use cases, their numbers in bold. */
function shown(item: ApprovedItem): AdfNode[] {
  return coveredSections(item.stage, item.language, item.covered).flatMap((s) => {
    const lines = s.lines.map((l) => [...inline(l.number, [STRONG]), ...inline(l.text)]);
    return [heading(3, s.title), bulletList(s.more ? [...lines, inline(s.more)] : lines)];
  });
}

/** Jira labels hold no spaces and at most 255 characters. */
export const jiraLabel = (s: string) => s.trim().replace(/\s+/g, '-').slice(0, 255);

/**
 * `epicCode`: the code of the item's platform Epic, given when that Epic has
 * no issue of its own (decision Q1: it becomes a label).
 */
export function jiraContent(item: ApprovedItem, itemLink: string, epicCode?: string): JiraContent {
  const footer = inLanguage(WORDS, item.language).footer.replace('{{code}}', item.code).replace('{{version}}', String(item.version));
  const priority = Number(str(item.data.priority));
  return {
    summary: item.title.replace(/\s+/g, ' ').trim().slice(0, 255),
    description: doc([...SECTIONS[item.stage].flatMap((key) => section(item, key)), ...shown(item), paragraph(inline(footer, [EM, linkTo(itemLink)]))]),
    labels: [...new Set([identityTag(item.id), item.code, ...(epicCode ? [epicCode] : []), ...item.tags].map(jiraLabel).filter(Boolean))],
    priority: priority >= 1 && priority <= 4 ? priority : null,
  };
}
