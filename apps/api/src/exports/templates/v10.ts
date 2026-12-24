import type { ExportTemplate } from '../model.js';
import { LABELS_V10 } from './labels-v10.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 10 (release 4, F16.1): the layout of template 1 with the
 * words of the release form and the go-live checklist. Never change what it writes.
 */
export const TEMPLATE_V10: ExportTemplate = { ...TEMPLATE_V1, version: 10, labels: LABELS_V10 };
