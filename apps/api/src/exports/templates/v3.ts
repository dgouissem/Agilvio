import type { ExportTemplate } from '../model.js';
import { LABELS_V3 } from './labels-v3.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 3 (release 3, F10.1): the layout of template 1 with the
 * words of the technical specification form added. Never change what it writes.
 */
export const TEMPLATE_V3: ExportTemplate = { ...TEMPLATE_V1, version: 3, labels: LABELS_V3 };
