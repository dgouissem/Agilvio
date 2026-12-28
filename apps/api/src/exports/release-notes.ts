/**
 * US-1605 and US-1606: RELEASE_NOTES.md, the notes of an approved release
 * for its users, and the body of its draft GitHub release. Same input,
 * same file: no clock is read here.
 */
import type { Labels } from './labels.js';
import type { Language } from './model.js';
import { wordsOf } from '../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../i18n/languages.js';

type Data = Record<string, unknown>;

const WORDS: ByLanguage<{ title: string; from: string; planned: string; features: string; known: string; none: string }> = {
  en: {
    title: 'Release notes',
    from: 'Approved version {{version}} of {{code}}, approved on {{date}}.',
    planned: 'Planned for {{date}}',
    features: 'In this release',
    known: 'Known issues',
    none: 'None.',
  },
  fr: {
    title: 'Notes de version',
    from: 'Version approuvée {{version}} de {{code}}, approuvée le {{date}}.',
    planned: 'Prévue le {{date}}',
    features: 'Dans cette mise en production',
    known: 'Problèmes connus',
    none: 'Aucun.',
  },
  ...wordsOf((w) => w.releaseNotes),
};

export interface ReleaseNotesInput {
  language: Language;
  labels: Labels;
  release: { code: string; version: number; approvedAt: Date; data: Data };
  /** The Features of the release, by code. */
  features: { code: string; title: string }[];
}

/** A file and tag name for a release's name: "Mobile onboarding 1.0" is "mobile-onboarding-1.0". */
export function releaseSlug(name: string, fallback: string) {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .replace(/\.{2,}/g, '.')
    .slice(0, 60)
    .replace(/[-.]+$/g, '');
  return slug || fallback.toLowerCase();
}

export function releaseName(data: Data, code: string) {
  return text(data.version) || code;
}

export function renderReleaseNotes(input: ReleaseNotesInput): string {
  const w = inLanguage(WORDS, input.language);
  const form = input.labels.forms.acceptance_release;
  const { data } = input.release;
  const date = input.release.approvedAt.toISOString().slice(0, 10);
  const out = [`# ${w.title}: ${oneLine(releaseName(data, input.release.code))}`, '', fill(w.from, { version: String(input.release.version), code: input.release.code, date }), ''];
  const planned = text(data.planned_at);
  if (planned) out.push(`${fill(w.planned, { date: planned })}${text(data.planned_window) ? `, ${oneLine(text(data.planned_window))}` : ''}.`, '');
  const notes = text(data.release_notes);
  if (notes) out.push(notes, '');
  out.push(`## ${w.features}`, '');
  if (!input.features.length) out.push(w.none);
  for (const f of input.features) out.push(`- ${f.code} ${oneLine(f.title)}`);
  out.push('', `## ${w.known}`, '');
  const issues = rows(data.known_issues).filter((r) => text(r.defect));
  if (!issues.length) out.push(w.none);
  const workaround = form?.fields.known_issues?.columns?.workaround ?? 'Workaround';
  for (const r of issues) out.push(`- ${oneLine(text(r.defect))}${text(r.workaround) ? `. ${workaround}: ${oneLine(text(r.workaround))}` : ''}`);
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
