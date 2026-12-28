import type { ExportTemplate } from '../model.js';
import { TEMPLATE_V1 } from './v1.js';
import { TEMPLATE_V2 } from './v2.js';
import { TEMPLATE_V3 } from './v3.js';
import { TEMPLATE_V4 } from './v4.js';
import { TEMPLATE_V5 } from './v5.js';
import { TEMPLATE_V6 } from './v6.js';
import { TEMPLATE_V7 } from './v7.js';
import { TEMPLATE_V8 } from './v8.js';
import { TEMPLATE_V9 } from './v9.js';
import { TEMPLATE_V10 } from './v10.js';
import { TEMPLATE_V11 } from './v11.js';
import { TEMPLATE_V12 } from './v12.js';

/**
 * Every export template ever used (US-417). Exports keep the version they
 * were made with; old versions stay here so those exports can be produced
 * again word for word. Add new versions at the end.
 */
export const TEMPLATES: readonly ExportTemplate[] = [TEMPLATE_V1, TEMPLATE_V2, TEMPLATE_V3, TEMPLATE_V4, TEMPLATE_V5, TEMPLATE_V6, TEMPLATE_V7, TEMPLATE_V8, TEMPLATE_V9, TEMPLATE_V10, TEMPLATE_V11, TEMPLATE_V12];

export const LATEST_TEMPLATE = TEMPLATES[TEMPLATES.length - 1]!;

export function templateVersion(version: number): ExportTemplate | undefined {
  return TEMPLATES.find((t) => t.version === version);
}
