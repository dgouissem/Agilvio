import type { Stage } from '../access/permissions.js';
import type { StepRule } from './resolve.js';

/** Reasons and review time of a stage (field catalogue, "Other defaults"). */
export interface StageSettings {
  reasonToReject: boolean;
  reasonForChanges: boolean;
  reasonToApprove: boolean;
  reviewDays: number;
}

export const DEFAULT_SETTINGS: StageSettings = { reasonToReject: true, reasonForChanges: true, reasonToApprove: false, reviewDays: 5 };

const step = (position: number, role: string, standInRole: string | null): StepRule => ({
  position,
  role,
  userId: null,
  everyone: false,
  minCount: 1,
  afterPrevious: false,
  standInRole,
  standInUserId: null,
});

/**
 * The default template, the same as app.add_default_approval_rules in the
 * database (a test keeps the two equal). Used to tell Default from
 * Customised on the overview (US-306).
 */
export const DEFAULT_STEPS: Record<Stage, StepRule[]> = {
  business_request: [step(1, 'product_owner', 'sponsor')],
  epic: [step(1, 'sponsor', null)],
  feature: [step(1, 'product_owner', 'sponsor')],
  functional_spec: [step(1, 'product_owner', 'sponsor'), step(2, 'solution_architect', null)],
  user_story: [step(1, 'product_owner', 'sponsor')],
  // Release 3, decision Q5 A.
  ux_ui_design: [step(1, 'product_owner', 'sponsor')],
  technical_spec: [step(1, 'solution_architect', 'tech_lead')],
  development_preparation: [step(1, 'solution_architect', 'tech_lead')],
  test_strategy: [step(1, 'product_owner', 'sponsor'), step(2, 'tech_lead', 'solution_architect')],
  // Release 4, decision Q5 A.
  implementation: [step(1, 'tech_lead', 'solution_architect')],
  qa_validation: [step(1, 'product_owner', 'sponsor')],
  acceptance_release: [step(1, 'product_owner', null), step(2, 'sponsor', null)],
};

const STEP_KEYS = ['position', 'role', 'userId', 'everyone', 'minCount', 'afterPrevious', 'standInRole', 'standInUserId'] as const;
const SETTING_KEYS = ['reasonToReject', 'reasonForChanges', 'reasonToApprove', 'reviewDays'] as const;

/** Same steps and settings, ignoring order of the list and extra fields. */
export function sameStage(a: { steps: readonly StepRule[] } & StageSettings, b: { steps: readonly StepRule[] } & StageSettings): boolean {
  if (SETTING_KEYS.some((k) => a[k] !== b[k])) return false;
  if (a.steps.length !== b.steps.length) return false;
  const sorted = (steps: readonly StepRule[]) => [...steps].sort((x, y) => x.position - y.position);
  const [sa, sb] = [sorted(a.steps), sorted(b.steps)];
  return sa.every((s, i) => STEP_KEYS.every((k) => s[k] === sb[i][k]));
}

export function isDefaultStage(stage: Stage, rules: { steps: readonly StepRule[] } & StageSettings): boolean {
  return sameStage(rules, { ...DEFAULT_SETTINGS, steps: DEFAULT_STEPS[stage] });
}
