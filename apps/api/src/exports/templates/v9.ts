import type { ExportTemplate } from '../model.js';
import { LABELS_V9 } from './labels-v9.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 9 (release 4, F15.1): the layout of template 1 with the
 * words of the QA validation. Never change what it writes.
 */
export const TEMPLATE_V9: ExportTemplate = { ...TEMPLATE_V1, version: 9, labels: LABELS_V9 };
