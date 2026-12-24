import type { ExportTemplate } from '../model.js';
import { LABELS_V4 } from './labels-v4.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 4 (release 3, F11.1): the layout of template 1 with the
 * words of the development plan form added. Never change what it writes.
 */
export const TEMPLATE_V4: ExportTemplate = { ...TEMPLATE_V1, version: 4, labels: LABELS_V4 };
