import type { ExportTemplate } from '../model.js';
import { TEMPLATE_V1 } from './v1.js';

/**
 * Every export template ever used (US-417). Exports keep the version they
 * were made with; old versions stay here so those exports can be produced
 * again word for word. Add new versions at the end.
 */
export const TEMPLATES: readonly ExportTemplate[] = [TEMPLATE_V1];

export const LATEST_TEMPLATE = TEMPLATES[TEMPLATES.length - 1]!;

export function templateVersion(version: number): ExportTemplate | undefined {
  return TEMPLATES.find((t) => t.version === version);
}
