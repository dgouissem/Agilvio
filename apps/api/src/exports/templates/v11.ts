import { wordsOf } from '../../i18n/documents/index.js';
import type { ExportTemplate } from '../model.js';
import { LABELS_V11 } from './labels-v11.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 11: the layout of template 1 in every language the app is
 * translated into, not only English and French, and with the languages told
 * apart (English (UK) and English (US)). Never change what it writes; a
 * language translated later is added to it.
 */
export const TEMPLATE_V11: ExportTemplate = {
  ...TEMPLATE_V1,
  version: 11,
  labels: LABELS_V11,
  words: { ...TEMPLATE_V1.words, ...wordsOf((w) => w.exports) },
};
