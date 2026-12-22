/**
 * US-509: the company's writing style for AI help. A tenant admin sets the
 * tone, the level of detail and a glossary; every drafting prompt gets them,
 * and the quality checks of F5.3 use the glossary too.
 */
import { z } from 'zod';

export const TONES = ['plain', 'formal', 'friendly'] as const;
export const DETAILS = ['brief', 'standard', 'detailed'] as const;
export const MAX_GLOSSARY = 100;

export const styleInput = z.object({
  tone: z.enum(TONES),
  detail: z.enum(DETAILS),
  glossary: z
    .array(
      z.object({
        term: z.string().trim().min(1).max(80),
        meaning: z.string().trim().max(300),
        /** The approved translation in the other language (US-515); empty when there is none. */
        translation: z.string().trim().max(80).default(''),
      }),
    )
    .max(MAX_GLOSSARY)
    .refine((g) => new Set(g.map((e) => e.term.toLowerCase())).size === g.length, { message: 'DUPLICATE_TERM' }),
});

export type AiStyle = z.output<typeof styleInput>;

export const DEFAULT_STYLE: AiStyle = { tone: 'plain', detail: 'standard', glossary: [] };

/** The saved style, with defaults for anything missing or unreadable. */
export function readStyle(saved: unknown): AiStyle {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  const parsed = styleInput.safeParse({ ...DEFAULT_STYLE, ...s });
  return parsed.success ? parsed.data : DEFAULT_STYLE;
}

const TONE_TEXT: Record<AiStyle['tone'], string> = {
  plain: 'plain and direct: short sentences, everyday words',
  formal: 'formal and precise, as in a contract or a policy',
  friendly: 'friendly and simple, as if explaining to a colleague',
};

const DETAIL_TEXT: Record<AiStyle['detail'], string> = {
  brief: 'brief: only what a reviewer needs, no more than a few lines per field',
  standard: 'standard: enough for a reviewer to understand without asking',
  detailed: 'detailed: cover edge cases and give reasons where the material has them',
};

/** The style as prompt text. */
export function styleText(style: AiStyle): string {
  const lines = [`Company writing style: ${TONE_TEXT[style.tone]}.`, `Level of detail: ${DETAIL_TEXT[style.detail]}.`];
  if (style.glossary.length) {
    lines.push(
      'Company glossary: use these terms exactly as written, with these meanings, instead of synonyms:',
      ...style.glossary.map((g) => `- ${g.term}${g.meaning ? `: ${g.meaning}` : ''}${g.translation ? ` (approved translation: ${g.translation})` : ''}`),
    );
  }
  return lines.join('\n');
}
