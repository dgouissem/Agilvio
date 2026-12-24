import type { ExportTemplate } from '../model.js';
import { LABELS_V6 } from './labels-v6.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 6 (release 3, F13.3): the layout of template 1 with the
 * words of the Definition of Done and environment lists added, so the
 * development and test stages print their names, not their keys. Never change what it writes.
 */
export const TEMPLATE_V6: ExportTemplate = { ...TEMPLATE_V1, version: 6, labels: LABELS_V6 };
