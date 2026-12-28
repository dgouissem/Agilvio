import type { ColumnField, FieldDefinition } from '../../forms/types.js';
import type { ExportInput, ExportItem, ExportTemplate, Words } from '../model.js';
import type { Labels } from '../labels.js';
import { inLanguage } from '../../i18n/languages.js';
import { LABELS_V1 } from './labels-v1.js';

/**
 * Export template 1 (US-415 to US-417). Never change what it writes: an
 * export made with it must come out the same when produced again. A layout
 * or wording change is a new template version.
 */
const WORDS: ExportTemplate['words'] = {
  en: {
    project: 'Project',
    item: 'Item',
    stage: 'Stage',
    version: 'Version',
    status: 'Approval status',
    approvedBy: 'Approved by',
    submitted: 'Submitted',
    decided: 'Decided',
    contentLanguage: 'Written in',
    documentLanguage: 'Document language',
    exported: 'Exported',
    template: 'Export template',
    owner: 'Owner',
    contributors: 'Contributors',
    tags: 'Tags',
    notFilled: '_Not filled in_',
    yes: 'Yes',
    no: 'No',
    none: 'None',
    onlyApproved: 'Approved versions only',
    allVersions: 'Latest version of each item',
    versions: 'Versions',
    items: 'Items',
    noItems: '_No items._',
  },
  fr: {
    project: 'Projet',
    item: 'Élément',
    stage: 'Étape',
    version: 'Version',
    status: 'Statut d’approbation',
    approvedBy: 'Approuvé par',
    submitted: 'Soumis le',
    decided: 'Décidé le',
    contentLanguage: 'Rédigé en',
    documentLanguage: 'Langue du document',
    exported: 'Exporté',
    template: 'Modèle d’export',
    owner: 'Responsable',
    contributors: 'Contributeurs',
    tags: 'Étiquettes',
    notFilled: '_Non renseigné_',
    yes: 'Oui',
    no: 'Non',
    none: 'Aucun',
    onlyApproved: 'Versions approuvées uniquement',
    allVersions: 'Dernière version de chaque élément',
    versions: 'Versions',
    items: 'Éléments',
    noItems: '_Aucun élément._',
  },
};

export const TEMPLATE_V1: ExportTemplate = { version: 1, labels: LABELS_V1, words: WORDS, render };

const day = (d: Date) => d.toISOString().slice(0, 10);
const minute = (d: Date) => `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;

/** Text in a table cell: one line, no column breaks. */
const cell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
/** Text in a heading or list entry: one line. */
const line = (s: string) => s.replace(/\r?\n+/g, ' ').trim();

function render(input: ExportInput, template: ExportTemplate): string {
  const words = inLanguage(template.words, input.language);
  const labels = inLanguage(template.labels, input.language);
  const out: string[] = [];
  const stageName = labels.forms[input.stage]?.title ?? input.stage;
  const project = `${input.project.key} ${line(input.project.name)}`;

  if (input.scope === 'item') {
    const item = input.items[0]!;
    out.push(`# ${item.code} ${line(item.title)}`, '');
    out.push(
      table([
        [words.project, project],
        [words.item, `${item.code} ${line(item.title)}`],
        [words.stage, stageName],
        [words.version, String(item.version.number)],
        [words.status, statusText(item, labels, words)],
        [words.contentLanguage, labels.languages[item.version.contentLanguage] ?? item.version.contentLanguage],
        [words.documentLanguage, labels.languages[input.language] ?? input.language],
        [words.exported, `${minute(input.exportedAt)}, ${input.exportedBy}`],
        [words.template, String(template.version)],
      ]),
    );
    out.push(...itemBody(item, labels, words, '##'));
  } else {
    out.push(`# ${stageName}: ${line(input.project.name)}`, '');
    out.push(
      table([
        [words.project, project],
        [words.stage, stageName],
        [words.versions, input.approvedOnly ? words.onlyApproved : words.allVersions],
        [words.items, String(input.items.length)],
        [words.documentLanguage, labels.languages[input.language] ?? input.language],
        [words.exported, `${minute(input.exportedAt)}, ${input.exportedBy}`],
        [words.template, String(template.version)],
      ]),
    );
    if (input.items.length === 0) out.push('', words.noItems);
    for (const item of input.items) {
      out.push('', `## ${item.code} ${line(item.title)}`, '');
      out.push(
        table([
          [words.version, String(item.version.number)],
          [words.status, statusText(item, labels, words)],
          [words.contentLanguage, labels.languages[item.version.contentLanguage] ?? item.version.contentLanguage],
        ]),
      );
      out.push(...itemBody(item, labels, words, '###'));
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function statusText(item: ExportItem, labels: Labels, words: Words) {
  const status = labels.statuses[item.version.status] ?? item.version.status;
  const parts = [status];
  if (item.version.decidedAt && item.version.status !== 'in_review') parts.push(`${words.decided} ${day(item.version.decidedAt)}`);
  else if (item.version.submittedAt) parts.push(`${words.submitted} ${day(item.version.submittedAt)}`);
  if (item.approvals.length) {
    parts.push(`${words.approvedBy} ${item.approvals.map((a) => `${a.name} (${day(a.decidedAt)})`).join(', ')}`);
  }
  return parts.join(' · ');
}

function itemBody(item: ExportItem, labels: Labels, words: Words, h: string): string[] {
  const out: string[] = [''];
  out.push(
    table([
      [words.owner, item.ownerName],
      [words.contributors, item.contributorNames.join(', ') || words.none],
      [words.tags, item.version.tags.join(', ') || words.none],
    ]),
  );
  const formLabels = labels.forms[item.form.key];
  for (const field of item.form.fields) {
    const label = formLabels?.fields[field.key]?.label || field.key;
    out.push('', `${h} ${label}`, '');
    const body = value(field, item.version.data[field.key], item, labels, words);
    out.push(body.length ? body.join('\n') : words.notFilled);
  }
  return out;
}

function table(rows: [string, string][]): string {
  return ['| | |', '|---|---|', ...rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)].join('\n');
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** The lines a field's value prints as; none when the field is empty. */
function value(field: FieldDefinition, v: unknown, item: ExportItem, labels: Labels, words: Words): string[] {
  switch (field.type) {
    case 'statement': {
      const part = (k: string) => (typeof item.version.data[k] === 'string' ? line(item.version.data[k] as string) : '');
      const [persona, need, benefit] = field.parts.map(part);
      if (!persona && !need && !benefit) return [];
      return [
        labels.statement
          .replace('{{persona}}', persona || '…')
          .replace('{{need}}', need || '…')
          .replace('{{benefit}}', benefit || '…'),
      ];
    }
    case 'checklist': {
      const ticked = new Set(strings(v));
      const entries = item.version.lists[field.items.tenantList] ?? [];
      return entries.map((e) => `- [${ticked.has(e.key) ? 'x' : ' '}] ${line(listLabel(field.items.tenantList, e, labels))}`);
    }
    case 'repeatable': {
      if (!Array.isArray(v) || v.length === 0) return [];
      const columns = labels.forms[item.form.key]?.fields[field.key]?.columns ?? {};
      const head = field.columns.map((c) => cell(columns[c.key] || c.key));
      const rows = v.map((row) => {
        const r = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
        return field.columns.map((c) => cell(scalar(c, r[c.key], item, labels, words) ?? ''));
      });
      return [`| ${head.join(' | ')} |`, `|${head.map(() => '---|').join('')}`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
    }
    case 'list':
    case 'tags':
      return strings(v).filter((s) => s.trim()).map((s) => `- ${line(s)}`);
    case 'multi_choice':
      return strings(v).map((k) => `- ${line(choiceLabel(field.choices, k, item, labels))}`);
    case 'people':
      return strings(v).map((id) => `- ${item.people[id] ?? id}`);
    case 'link':
      if (field.many) return strings(v).map((id) => `- ${linked(id, item)}`);
      return typeof v === 'string' && v ? [linked(v, item)] : [];
    case 'derived_choice':
      if (field.many) return strings(v).map((s) => `- ${line(s)}`);
      return typeof v === 'string' && v ? [line(v)] : [];
    case 'attachments': {
      if (!Array.isArray(v)) return [];
      return v.map((entry) => {
        const e = (entry ?? {}) as { label?: string; url?: string; fileId?: string };
        if (e.fileId) {
          const name = item.files[e.fileId] ?? e.fileId;
          return `- ${line(e.label ? `${e.label} (${name})` : name)}`;
        }
        return `- [${line(e.label || e.url || '')}](${e.url ?? ''})`;
      });
    }
    case 'long_text':
      return typeof v === 'string' && v.trim() ? [v.trim()] : [];
    default: {
      const s = scalar(field, v, item, labels, words);
      return s === null ? [] : [s];
    }
  }
}

/** A value of a simple type, as one line; null when empty. */
function scalar(field: ColumnField, v: unknown, item: ExportItem, labels: Labels, words: Words): string | null {
  if (isEmpty(v)) return null;
  switch (field.type) {
    case 'boolean':
      return v === true ? words.yes : words.no;
    case 'choice':
      return line(choiceLabel(field.choices, String(v), item, labels));
    case 'person':
      return item.people[String(v)] ?? String(v);
    case 'number':
      return String(v);
    default:
      return typeof v === 'string' ? (field.type === 'long_text' ? v.trim() : line(v)) : JSON.stringify(v);
  }
}

function choiceLabel(
  source: { list: string } | { tenantList: string } | { options: string } | { derived: string },
  key: string,
  item: ExportItem,
  labels: Labels,
): string {
  // Choices offered by linked items are stored as shown (release 3 stages).
  if ('options' in source || 'derived' in source) return key;
  if ('list' in source) return labels.choices[source.list]?.[key] ?? key;
  const entry = (item.version.lists[source.tenantList] ?? []).find((e) => e.key === key);
  return entry ? listLabel(source.tenantList, entry, labels) : key;
}

function listLabel(list: string, entry: { key: string; label?: string }, labels: Labels) {
  return entry.label ?? labels.lists[list]?.[entry.key] ?? entry.key;
}

function linked(id: string, item: ExportItem) {
  const l = item.linked[id];
  return l ? `${l.code} ${line(l.title)}` : id;
}

/**
 * The lines one field prints as, for the agent hand-off package (US-520),
 * so a field reads the same in an export and in a package.
 */
export const fieldLines = value;
