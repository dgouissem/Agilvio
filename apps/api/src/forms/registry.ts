import type { Stage } from '../access/permissions.js';
import { BUSINESS_REQUEST_V1 } from './definitions/business-request.js';
import { EPIC_V1 } from './definitions/epic.js';
import { FEATURE_V1 } from './definitions/feature.js';
import { FUNCTIONAL_SPEC_V1, FUNCTIONAL_SPEC_V2 } from './definitions/functional-spec.js';
import { USER_STORY_V1, USER_STORY_V2 } from './definitions/user-story.js';
import { TECHNICAL_SPEC_V1 } from './definitions/technical-spec.js';
import { UX_UI_DESIGN_V1 } from './definitions/ux-ui-design.js';
import { DEVELOPMENT_PLAN_V1 } from './definitions/development-plan.js';
import { TEST_STRATEGY_V1 } from './definitions/test-strategy.js';
import { IMPLEMENTATION_V1 } from './definitions/implementation.js';
import { QA_VALIDATION_V1 } from './definitions/qa-validation.js';
import { ACCEPTANCE_RELEASE_V1 } from './definitions/acceptance-release.js';
import type { FormDefinition } from './types.js';

/**
 * Every form definition ever published, oldest first per stage. A saved
 * version names the definition version it used, so old items keep working
 * after a form changes.
 */
const ALL: FormDefinition[] = [BUSINESS_REQUEST_V1, EPIC_V1, FEATURE_V1, FUNCTIONAL_SPEC_V1, FUNCTIONAL_SPEC_V2, USER_STORY_V1, USER_STORY_V2, UX_UI_DESIGN_V1, TECHNICAL_SPEC_V1, DEVELOPMENT_PLAN_V1, TEST_STRATEGY_V1, IMPLEMENTATION_V1, QA_VALIDATION_V1, ACCEPTANCE_RELEASE_V1];

/** Item code prefixes are fixed even before a stage's form exists. */
export const CODE_PREFIX: Record<Stage, string> = {
  business_request: 'BR',
  epic: 'EP',
  feature: 'FE',
  functional_spec: 'FS',
  user_story: 'US',
  ux_ui_design: 'UX',
  technical_spec: 'TS',
  development_preparation: 'DP',
  test_strategy: 'TP',
  implementation: 'IM',
  qa_validation: 'QA',
  acceptance_release: 'RL',
};

export function latestForm(stage: Stage): FormDefinition | undefined {
  return ALL.filter((f) => f.key === stage).sort((a, b) => b.version - a.version)[0];
}

export function formVersion(stage: string, version: number): FormDefinition | undefined {
  return ALL.find((f) => f.key === stage && f.version === version);
}

/**
 * The form a reopened item continues with: the latest one when it still has
 * every field of the version it comes from, so nothing filled in is lost;
 * otherwise the same form as before.
 */
export function formForReopen(stage: string, version: number): FormDefinition | undefined {
  const current = formVersion(stage, version);
  const latest = current && latestForm(current.key);
  if (!current || !latest) return current;
  return current.fields.every((f) => latest.fields.some((l) => l.key === f.key && l.type === f.type)) ? latest : current;
}

export function allForms(): readonly FormDefinition[] {
  return ALL;
}
