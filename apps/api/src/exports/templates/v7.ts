import type { ExportTemplate } from '../model.js';
import { LABELS_V7 } from './labels-v7.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 7 (release 5, F21.1): the layout of template 1 with the
 * words of use cases on specifications and stories. Never change what it writes.
 */
export const TEMPLATE_V7: ExportTemplate = { ...TEMPLATE_V1, version: 7, labels: LABELS_V7 };
