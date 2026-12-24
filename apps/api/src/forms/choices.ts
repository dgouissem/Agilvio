import type { ChoiceListKey, TenantListKey } from './types.js';

/**
 * Platform choice lists. Values are stored as these keys (high, not "High" or
 * "Élevée"), so people in different languages work on the same item; the
 * labels are in the translation files under choices.<list>.<key>.
 */
export const CHOICE_LISTS: Record<ChoiceListKey, readonly string[]> = {
  urgency: ['low', 'medium', 'high', 'critical'],
  benefit_type: ['revenue', 'cost_saving', 'risk_compliance', 'customer_experience', 'employee_efficiency', 'other'],
  // Same scale as Azure DevOps (field catalogue decision 5).
  priority: ['1', '2', '3', '4'],
  size: ['xs', 's', 'm', 'l', 'xl'],
  story_points: ['1', '2', '3', '5', '8', '13'],
  requirement_priority: ['must', 'should', 'could'],
  actor_kind: ['internal', 'external'],
  nfr_category: ['performance', 'security', 'privacy', 'availability', 'accessibility', 'usability', 'other'],
  question_state: ['open', 'closed'],
  currency: ['EUR', 'USD', 'GBP', 'CHF'],
  design_link_kind: ['wireframe', 'mockup', 'prototype', 'other'],
  screen_size: ['phone', 'tablet', 'desktop'],
  accessibility_target: ['wcag22_aa', 'wcag22_aaa', 'other'],
  interface_direction: ['in', 'out'],
  risk_impact: ['low', 'medium', 'high'],
  task_kind: ['development', 'test', 'devops', 'documentation'],
  test_level: ['unit', 'integration', 'end_to_end', 'performance', 'security', 'accessibility', 'user_acceptance'],
  test_case_kind: ['functional', 'negative', 'edge'],
  // Release 4, stage 11 (QA validation).
  test_result: ['passed', 'failed', 'blocked', 'not_run'],
  defect_severity: ['critical', 'major', 'minor'],
  defect_status: ['open', 'fixed', 'accepted'],
  qa_recommendation: ['ready', 'ready_with_known_issues', 'not_ready'],
};

export interface ListEntry {
  key: string;
  /** Typed by the company. Absent on platform defaults, which are translated. */
  label?: string;
}

/** What a company starts with before editing its lists (US-204). */
export const DEFAULT_TENANT_LISTS: Record<TenantListKey, ListEntry[]> = {
  strategic_goals: [],
  definition_of_ready: [
    { key: 'clear_user_benefit' },
    { key: 'testable_criteria' },
    { key: 'dependencies_known' },
    { key: 'design_ready' },
    { key: 'estimated' },
    { key: 'fits_sprint' },
  ],
  // Release 3, stage 8 (US-1103).
  definition_of_done: [
    { key: 'code_reviewed' },
    { key: 'unit_tests_pass' },
    { key: 'acceptance_met' },
    { key: 'docs_updated' },
    { key: 'deployed_test' },
  ],
  environments: [{ key: 'dev' }, { key: 'test' }, { key: 'staging' }, { key: 'production' }],
  // Release 4, stage 12 (US-1603).
  go_live_checklist: [
    { key: 'notes_ready' },
    { key: 'rollback_tested' },
    { key: 'backup_done' },
    { key: 'monitoring_ready' },
    { key: 'support_informed' },
  ],
};

export const TENANT_LIST_KEYS = Object.keys(DEFAULT_TENANT_LISTS) as TenantListKey[];
