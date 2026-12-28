import { de } from './de.js';
import type { NotificationKind } from '../../notifications/email-templates.js';
import type { Words as ExportWords } from '../../exports/model.js';
import type { Language } from '../languages.js';

/**
 * The fixed words of emails, exports, tickets and hand-off packages in the
 * languages added after English and French, whose words stay next to the code
 * that writes them. American English has none: it reads the English ones.
 */
export interface DocumentWords {
  email: {
    kinds: Record<NotificationKind, { subject: string; body: string }>;
    /** Added after the body when the review has a due date; {{due}}. */
    decideBy: string;
    wasDue: string;
    open: string;
    footer: string;
    settings: string;
  };
  exports: ExportWords;
  releaseNotes: { title: string; from: string; planned: string; features: string; known: string; none: string };
  testCases: { title: string; from: string; criteria: string; none: string; yes: string; no: string };
  handoff: {
    intro: string;
    about: string;
    brief: string;
    context: string;
    requirements: string;
    data: string;
    acceptance: string;
    questions: string;
    details: string;
    rules: string;
    from: string;
    records: string;
    none: string;
    approved: string;
    by: string;
    plan: string;
  };
  handoffRules: string[];
  /** What a ticket says around the item's own text, in every project tool. */
  ticket: {
    footer: string;
    given: string;
    when: string;
    then: string;
    /** The text did not fit. */
    more: string;
    component: string;
    estimate: string;
    hours: string;
    plan: string;
    case: string;
    severity: string;
    build: string;
    environment: string;
    run: string;
    gone: string;
    actor: string;
    steps: string;
    result: string;
    /** {{count}} rows did not fit. */
    moreRows: string;
  };
}

export const DOCUMENT_WORDS: Partial<Record<Language, DocumentWords>> = { de };

/** One part of these words, for each language that has them. */
export function wordsOf<T>(pick: (words: DocumentWords) => T): Partial<Record<Language, T>> {
  return Object.fromEntries(Object.entries(DOCUMENT_WORDS).map(([language, words]) => [language, pick(words)]));
}
