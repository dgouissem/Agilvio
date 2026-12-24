import type { ExportTemplate } from '../model.js';
import { LABELS_V8 } from './labels-v8.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Export template 8 (release 4, F14.1): the layout of template 1 with the
 * words of the implementation record. Never change what it writes.
 */
export const TEMPLATE_V8: ExportTemplate = { ...TEMPLATE_V1, version: 8, labels: LABELS_V8 };
