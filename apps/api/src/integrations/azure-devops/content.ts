import type { PatchOp } from './ado-client.js';
import { identityTag, type ApprovedItem } from '../project-tools/connector.js';
import { coveredSections } from '../project-tools/covered.js';
import { PLATFORM_FIELDS, toolPriority, type MappedField, type PriorityMapping, type SyncedStage, type TypeMapping } from '../project-tools/mapping.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../../i18n/languages.js';
import { ticketLabels } from '../project-tools/ticket-labels.js';

/**
 * F6.2 (US-604, US-606): what an approved item looks like in Azure DevOps.
 * Only platform-owned values are written (decision Q1); Azure DevOps keeps
 * state, sprint, assignee and effort.
 */

type Data = Record<string, unknown>;
type Lang = ApprovedItem['language'];

/** Values in platform terms, before the mapping picks the Azure DevOps fields. */
export interface PlatformValues {
  title: string;
  description: string;
  acceptance_criteria: string;
  priority: number | null;
  business_value: number | null;
  startDate: string | null;
  targetDate: string | null;
  tags: string[];
}

/** Sections that make up the description, per stage. */
const DESCRIPTION: Record<SyncedStage, string[]> = {
  epic: ['objective', 'business_outcome', 'expected_value', 'in_scope', 'out_of_scope', 'capabilities', 'assumptions'],
  feature: ['description', 'user_value', 'in_scope', 'out_of_scope', 'business_rules'],
  user_story: ['statement', 'description'],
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

export function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const text = (s: string) => escapeHtml(s.trim()).replace(/\r?\n/g, '<br>');
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strings = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const ul = (lines: string[]) => (lines.length ? `<ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>` : '');
const label = (lang: Lang, stage: string, key: string) => ticketLabels(lang).forms[stage]?.fields[key]?.label ?? key;

function statement(item: ApprovedItem) {
  const [persona, need, benefit] = ['persona', 'need', 'benefit'].map((k) => str(item.data[k]));
  if (!persona && !need && !benefit) return '';
  return ticketLabels(item.language).statement.replace('{{persona}}', persona || '…').replace('{{need}}', need || '…').replace('{{benefit}}', benefit || '…');
}

function section(item: ApprovedItem, key: string) {
  const v = key === 'statement' ? statement(item) : item.data[key];
  const body = Array.isArray(v) ? ul(strings(v).map(text)) : str(v) ? `<p>${text(str(v))}</p>` : '';
  if (!body) return '';
  // The story's statement needs no heading: it is the story.
  return key === 'statement' ? body : `<h3>${escapeHtml(label(item.language, item.stage, key))}</h3>${body}`;
}

/** F21.2: requirements and use cases, their numbers in bold. */
function shown(item: ApprovedItem) {
  return coveredSections(item.stage, item.language, item.covered)
    .map((s) => `<h3>${escapeHtml(s.title)}</h3>${ul([...s.lines.map((l) => `<b>${escapeHtml(l.number)}</b>${escapeHtml(l.text).replace(/\r?\n/g, '<br>')}`), ...(s.more ? [escapeHtml(s.more)] : [])])}`)
    .join('');
}

function acceptance(item: ApprovedItem) {
  if (item.stage === 'feature') return ul(strings(item.data.acceptance_conditions).map(text));
  if (item.stage !== 'user_story' || !Array.isArray(item.data.acceptance_criteria)) return '';
  const w = inLanguage(WORDS, item.language);
  const rows = (item.data.acceptance_criteria as unknown[]).map((row) => {
    const r = (row && typeof row === 'object' ? row : {}) as Data;
    const [given, when, then, free] = [str(r.given), str(r.when), str(r.then), str(r.text)];
    const gwt = given || when || then ? `<b>${w.given}</b> ${text(given)} <b>${w.when}</b> ${text(when)} <b>${w.then}</b> ${text(then)}` : '';
    return [gwt, free ? text(free) : ''].filter(Boolean).join('<br>');
  });
  return ul(rows.filter(Boolean));
}

const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : null);
const tag = (s: string) => s.replace(/[;,]/g, ' ').trim().slice(0, 100);

export function platformValues(item: ApprovedItem, itemLink: string): PlatformValues {
  const w = inLanguage(WORDS, item.language);
  const footer = `<p><i><a href="${escapeHtml(itemLink)}">${escapeHtml(w.footer.replace('{{code}}', item.code).replace('{{version}}', String(item.version)))}</a></i></p>`;
  const priority = Number(str(item.data.priority));
  const value = item.stage === 'epic' && typeof item.data.value_score === 'number' ? item.data.value_score : null;
  return {
    title: item.title.slice(0, 255),
    description: DESCRIPTION[item.stage].map((k) => section(item, k)).join('') + shown(item) + footer,
    acceptance_criteria: acceptance(item),
    // Priority 1 to 4 is the same scale in both (US-606).
    priority: priority >= 1 && priority <= 4 ? priority : null,
    business_value: value,
    startDate: item.stage === 'epic' ? date(item.data.start_date) : null,
    targetDate: item.stage === 'epic' ? date(item.data.target_date) : null,
    tags: [identityTag(item.id), item.code, ...item.tags.map(tag)].filter(Boolean),
  };
}

const DATE_FIELDS = { startDate: 'Microsoft.VSTS.Scheduling.StartDate', targetDate: 'Microsoft.VSTS.Scheduling.TargetDate' } as const;

/**
 * The field changes to send. Fields the work item type does not have are
 * left out (and listed); existing tags are kept, the platform's are added.
 */
export function fieldOps(values: PlatformValues, mapping: TypeMapping, priorities: PriorityMapping | null, available: string[], existingTags: string | null) {
  const has = new Set(available.map((f) => f.toLowerCase()));
  const ops: PatchOp[] = [];
  const skipped: string[] = [];
  /** What was written, by platform field: compared with Azure DevOps on read-back (US-609). */
  const sent: Partial<Record<MappedField, unknown>> = {};
  const set = (ref: string, value: unknown) => {
    if (!has.has(ref.toLowerCase())) {
      skipped.push(ref);
      return false;
    }
    ops.push({ op: 'add', path: `/fields/${ref}`, value });
    return true;
  };
  for (const key of PLATFORM_FIELDS) {
    const ref = mapping.fields[key];
    let value = values[key as keyof PlatformValues];
    if (!ref || value === null) continue;
    if (key === 'priority') value = Number(toolPriority(priorities, value as number));
    if (set(ref, value)) sent[key] = value;
  }
  for (const [key, ref] of Object.entries(DATE_FIELDS) as [keyof typeof DATE_FIELDS, string][]) {
    if (values[key]) set(ref, values[key]);
  }
  const tags = new Set((existingTags ?? '').split(';').map((t) => t.trim()).filter(Boolean));
  for (const t of values.tags) tags.add(t);
  ops.push({ op: 'add', path: '/fields/System.Tags', value: [...tags].join('; ') });
  return { ops, skipped, sent };
}

/** Plain text of an HTML value, to compare what Azure DevOps holds with what was sent. */
export function plainText(html: string) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}
