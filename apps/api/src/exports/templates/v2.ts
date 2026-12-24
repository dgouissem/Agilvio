import type { ExportTemplate } from '../model.js';
import { LABELS_V2 } from './labels-v2.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 2 (release 3, F9.1): the layout of template 1 with the
 * words of the UX/UI design form added. Never change what it writes.
 */
export const TEMPLATE_V2: ExportTemplate = { ...TEMPLATE_V1, version: 2, labels: LABELS_V2 };
