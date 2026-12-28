import { identityTag, type ApprovedItem } from '../project-tools/connector.js';
import { coveredSections } from '../project-tools/covered.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../../i18n/languages.js';
import { ticketLabels } from '../project-tools/ticket-labels.js';

/**
 * US-2003: what an approved item looks like as a GitHub issue. An issue has
 * a title and one text, so everything else the platform is in charge of is
 * part of that text, in GitHub's Markdown.
 */

/** GitHub takes 65,536 characters; the rest is for the footer. */
const MAX_TEXT = 60_000;

const SECTIONS: Record<ApprovedItem['stage'], string[]> = {
  epic: ['objective', 'business_outcome', 'expected_value', 'in_scope', 'out_of_scope', 'capabilities', 'assumptions'],
  feature: ['description', 'user_value', 'in_scope', 'out_of_scope', 'business_rules', 'acceptance_conditions'],
  user_story: ['statement', 'description', 'acceptance_criteria'],
};

const WORDS: ByLanguage<{ footer: string; given: string; when: string; then: string; more: string }> = {
  en: {
    footer: 'From the Delivery Platform: {{code}} version {{version}}, approved. Change it there: edits made here to this text come back as a proposal.',
    given: 'Given',
    when: 'when',
    then: 'then',
    more: 'The rest is on the platform.',
  },
  fr: {
    footer: 'Depuis la Delivery Platform : {{code}} version {{version}}, approuvée. Modifiez-la là-bas : les modifications de ce texte faites ici reviennent comme une proposition.',
    given: 'Étant donné',
    when: 'quand',
    then: 'alors',
    more: 'La suite est sur la plateforme.',
  },
  ...wordsOf((w) => w.ticket),
};

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

// ----- Markdown -----

const URL_IN_TEXT = /(https?:\/\/[^\s<>]+)/;
/** Nothing: it only keeps GitHub from seeing a name or a number behind the sign. */
const BREAK = '<!-- -->';

/**
 * What a person typed, shown as they typed it. "@anna" would write to that
 * GitHub user and "#12" would point to an issue that has nothing to do with it.
 */
export function plain(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .split(URL_IN_TEXT)
        .map((part, i) => (i % 2 ? part : part.replace(/[\\`*_{}[\]<>|~$&]/g, '\\$&').replace(/@(?=[\w-])|#(?=\d)/g, `$&${BREAK}`)))
        .join('')
        // Not a heading, list or line.
        .replace(/^([-+=#]|\d+(?=[.)]))/, (m) => (/\d/.test(m) ? `${m}\\` : `\\${m}`)),
    )
    .join('\n');
}

/** Further lines of an entry stay in it. */
const bullets = (entries: string[]) => entries.map((e) => `- ${e.replace(/\n+/g, '\n  ')}`).join('\n');

const MARKUP = /<!--[\s\S]*?-->|<\/?sub>|\\([!-/:-@[-`{-~])|\*\*|\[((?:\\.|[^\]\\])*)\]\([^)\s]*\)/g;
/** The readable text of an issue, the same whatever its markup: to show it, and to see whether a person changed it. */
export function issueText(markdown: string): string {
  const readable = (s: string): string => s.replace(MARKUP, (_, escaped?: string, linked?: string) => escaped ?? (linked === undefined ? '' : readable(linked)));
  return markdown
    .split(/\r?\n/)
    .map((line) => readable(line.replace(/^\s*(#{1,6}|[-*+]|>)\s+/, '')).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

// ----- finding an issue again -----

/** Not shown on GitHub, but found by its search. A label per item would fill the repository's list of labels. */
export const mark = (label: string) => `<!-- delivery-platform:${label} -->`;
export const marksOf = (body: string) => [...body.matchAll(/<!-- delivery-platform:(\S+) -->/g)].map((m) => m[1]!);

/** GitHub allows 50 characters. */
export const gitHubLabel = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 50).trim();
/** GitHub allows 256 characters. */
export const issueTitle = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 256);

export const footer = (text: string, link: string, label: string) => `<sub>[${plain(text)}](${link})</sub>\n${mark(label)}`;

// ----- items -----

function statement(item: ApprovedItem) {
  const [persona, need, benefit] = ['persona', 'need', 'benefit'].map((k) => str(item.data[k]));
  if (!persona && !need && !benefit) return '';
  return ticketLabels(item.language).statement
    .replace('{{persona}}', () => persona || '…')
    .replace('{{need}}', () => need || '…')
    .replace('{{benefit}}', () => benefit || '…');
}

/** One acceptance criterion: Given, when, then in bold, or the free text; both when both are filled in. */
function criterion(row: unknown, language: ApprovedItem['language']) {
  const r = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
  const steps = (['given', 'when', 'then'] as const).filter((k) => str(r[k])).map((k) => `**${inLanguage(WORDS, language)[k]}** ${plain(str(r[k]))}`);
  return [steps.join(' '), plain(str(r.text))].filter(Boolean).join('\n');
}

function section(item: ApprovedItem, key: string): string[] {
  if (key === 'statement') return [plain(statement(item))];
  const value = item.data[key];
  const body = Array.isArray(value) ? bullets(value.map((v) => (key === 'acceptance_criteria' ? criterion(v, item.language) : plain(str(v)))).filter(Boolean)) : plain(str(value));
  return body ? [`### ${ticketLabels(item.language).forms[item.stage]?.fields[key]?.label ?? key}`, body] : [];
}

/** Priority and business value: an issue has no field for them. */
function facts(item: ApprovedItem): string {
  const labels = ticketLabels(item.language);
  const name = (key: string) => labels.forms[item.stage]?.fields[key]?.label ?? key;
  const priority = labels.choices.priority?.[str(item.data.priority)];
  const value = item.stage === 'epic' && typeof item.data.value_score === 'number' ? String(item.data.value_score) : '';
  return [priority ? `**${name('priority')}**: ${plain(priority)}` : '', value ? `**${name('value_score')}**: ${value}` : ''].filter(Boolean).join('\n');
}

function shown(item: ApprovedItem): string[] {
  return coveredSections(item.stage, item.language, item.covered).flatMap((s) => {
    const lines = s.lines.map((l) => `**${plain(l.number)}**${/^\s/.test(l.text) ? ' ' : ''}${plain(l.text)}`);
    return [`### ${s.title}`, bullets(s.more ? [...lines, plain(s.more)] : lines)];
  });
}

export function issueBody(item: ApprovedItem, link: string): string {
  const w = inLanguage(WORDS, item.language);
  const parts = [...SECTIONS[item.stage].flatMap((key) => section(item, key)), facts(item), ...shown(item)].filter(Boolean);
  let room = MAX_TEXT;
  const fits = parts.findIndex((p) => (room -= p.length + 2) < 0);
  const text = fits === -1 ? parts : [...parts.slice(0, fits), plain(w.more)];
  return [...text, footer(w.footer.replace('{{code}}', item.code).replace('{{version}}', String(item.version)), link, identityTag(item.id))].join('\n\n');
}
