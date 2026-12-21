import type { Stage } from '../access/permissions.js';
import { BUSINESS_REQUEST_V1 } from './definitions/business-request.js';
import type { FormDefinition } from './types.js';

/**
 * Every form definition ever published, oldest first per stage. A saved
 * version names the definition version it used, so old items keep working
 * after a form changes. Forms for stages 2 to 5 arrive with US-402 to US-405.
 */
const ALL: FormDefinition[] = [BUSINESS_REQUEST_V1];

/** Item code prefixes are fixed even before a stage's form exists. */
export const CODE_PREFIX: Record<Stage, string> = {
  business_request: 'BR',
  epic: 'EP',
  feature: 'FE',
  functional_spec: 'FS',
  user_story: 'US',
};

export function latestForm(stage: Stage): FormDefinition | undefined {
  return ALL.filter((f) => f.key === stage).sort((a, b) => b.version - a.version)[0];
}

export function formVersion(stage: string, version: number): FormDefinition | undefined {
  return ALL.find((f) => f.key === stage && f.version === version);
}

export function allForms(): readonly FormDefinition[] {
  return ALL;
}
