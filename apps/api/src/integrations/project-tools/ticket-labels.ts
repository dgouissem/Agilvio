import type { Labels } from '../../exports/labels.js';
import { LATEST_TEMPLATE } from '../../exports/templates/index.js';
import { LABELS_V1 } from '../../exports/templates/labels-v1.js';
import { LABELS_V10 } from '../../exports/templates/labels-v10.js';
import { inLanguage, type Language } from '../../i18n/languages.js';

/**
 * The form words a ticket prints. English and French keep the words tickets
 * were first written with, so that a wording change does not look like an
 * edit; the languages added later have the current ones.
 */
const labels = (first: { en: Labels; fr: Labels }) => (language: Language) =>
  language === 'en' || language === 'fr' ? first[language] : inLanguage(LATEST_TEMPLATE.labels, language);

export const ticketLabels = labels(LABELS_V1);
/** Requirements and use cases, which came later. */
export const coveredLabels = labels(LABELS_V10);
