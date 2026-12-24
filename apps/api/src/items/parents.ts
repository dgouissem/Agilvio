import { STAGES, type Stage } from '../access/permissions.js';

/**
 * Which stage an item starts from, and the link field of its form that
 * points to that parent (US-406). Records raised on a parent show on its
 * children through the same links (US-407).
 */
export const FROM_PARENT: Partial<Record<Stage, { parent: Stage; field: string; many: boolean }>> = {
  epic: { parent: 'business_request', field: 'source_requests', many: true },
  feature: { parent: 'epic', field: 'parent_epic', many: false },
  functional_spec: { parent: 'feature', field: 'features', many: true },
  user_story: { parent: 'feature', field: 'parent_feature', many: false },
  // Release 3 (decision Q1).
  ux_ui_design: { parent: 'feature', field: 'feature', many: false },
  technical_spec: { parent: 'feature', field: 'feature', many: false },
  development_preparation: { parent: 'user_story', field: 'story', many: false },
  test_strategy: { parent: 'feature', field: 'feature', many: false },
  // Release 4: an implementation record follows one approved development plan.
  implementation: { parent: 'development_preparation', field: 'plan', many: false },
  // One test run of an approved test strategy.
  qa_validation: { parent: 'test_strategy', field: 'strategy', many: false },
};

/** Stages that can start from an item of this stage, in lifecycle order. */
export function childStages(stage: Stage): Stage[] {
  return STAGES.filter((s) => FROM_PARENT[s]?.parent === stage);
}

/** The parent item ids an item's form data points to. */
export function parentIds(stage: string, data: unknown): string[] {
  const rule = FROM_PARENT[stage as Stage];
  if (!rule || !data || typeof data !== 'object') return [];
  const value = (data as Record<string, unknown>)[rule.field];
  return [value].flat().filter((v): v is string => typeof v === 'string');
}
