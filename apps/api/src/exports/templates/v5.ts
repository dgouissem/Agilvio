import type { ExportTemplate } from '../model.js';
import { LABELS_V5 } from './labels-v5.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 5 (release 3, F12.1): the layout of template 1 with the
 * words of the test strategy form added. Never change what it writes.
 */
export const TEMPLATE_V5: ExportTemplate = { ...TEMPLATE_V1, version: 5, labels: LABELS_V5 };
