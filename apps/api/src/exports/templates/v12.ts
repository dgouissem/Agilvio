import type { ExportTemplate } from '../model.js';
import { LABELS_V12 } from './labels-v12.js';
import { TEMPLATE_V11 } from './v11.js';

/** Export template 12: template 11 with the form words of all 22 languages. */
export const TEMPLATE_V12: ExportTemplate = {
  ...TEMPLATE_V11,
  version: 12,
  labels: LABELS_V12,
};
