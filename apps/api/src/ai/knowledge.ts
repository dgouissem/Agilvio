import type { ByLanguage } from '../i18n/languages.js';

/**
 * The knowledge centre text the AI explains from (US-505): each stage's
 * guide and each field's label, help and example, as the app shows them.
 * They come from the web app's translation files; scripts/ai-knowledge.ts
 * copies them into generated/knowledge.ts so the API does not need the web
 * app's files at run time, and a test fails when the copy falls behind.
 */
export interface FieldKnowledge {
  label: string;
  help: string;
  example?: string;
  columns?: Record<string, string>;
}

export interface StageKnowledge {
  title: string;
  guide: { purpose: string; writer: string; approver: string; tips: string; next: string };
  fields: Record<string, FieldKnowledge>;
  /** The message of each check on Submit (US-514), "required" included. */
  checks: Record<string, string>;
}

export type Knowledge = Record<string, StageKnowledge>;
/** The AI reads it in English for the other languages and answers in the person's own. */
export type KnowledgeSet = ByLanguage<Knowledge> & { fr: Knowledge };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Picks the knowledge centre text out of one translation file of the web app. */
export function extractKnowledge(i18n: Json): Knowledge {
  const out: Knowledge = {};
  for (const [stage, raw] of Object.entries(obj(i18n.forms))) {
    const guide = obj(obj(raw).guide);
    const fields: Record<string, FieldKnowledge> = {};
    for (const [key, f] of Object.entries(obj(obj(raw).fields))) {
      const field: FieldKnowledge = { label: str(obj(f).label), help: str(obj(f).help) };
      if (typeof obj(f).example === 'string') field.example = str(obj(f).example);
      const columns = obj(obj(f).columns);
      if (Object.keys(columns).length) field.columns = Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, str(v)]));
      fields[key] = field;
    }
    out[stage] = {
      title: str(obj(raw).title),
      guide: {
        purpose: str(guide.purpose),
        writer: str(guide.writer),
        approver: str(guide.approver),
        tips: str(guide.tips),
        next: str(guide.next),
      },
      fields,
      checks: {
        required: str(obj(i18n.checks).required),
        ...Object.fromEntries(Object.entries(obj(obj(i18n.checks)[stage])).map(([k, v]) => [k, str(v)])),
      },
    };
  }
  return out;
}

/** The stage guide as plain lines, for a prompt. */
export function stageText(k: StageKnowledge): string {
  const g = k.guide;
  return [g.purpose, g.writer, g.approver, g.tips, g.next].filter(Boolean).join('\n');
}

/** One field's help as plain lines, for a prompt. */
export function fieldText(f: FieldKnowledge): string {
  const lines = [`${f.label}: ${f.help}`];
  if (f.columns) lines.push(`Columns: ${Object.values(f.columns).join(', ')}`);
  if (f.example) lines.push(`Example: ${f.example}`);
  return lines.join('\n');
}
