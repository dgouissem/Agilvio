/**
 * The one permission rule set of the platform (US-110, spec v0.8 section 3).
 *
 * Pure function, no database: the PermissionService loads the facts (roles,
 * admin levels) and asks `decide`. Every API endpoint goes through it, so
 * hiding a button in the screen is never the only protection.
 *
 * Item-level rules (owner, editors of the version, approval rules) are added
 * with the Features that create items (Epic 2) and approvals (Epic 3).
 */
import { PROJECT_ROLES, type ProjectRole } from './roles.js';

export const STAGES = [
  'business_request',
  'epic',
  'feature',
  'functional_spec',
  'user_story',
  // Release 3 (stages 6 to 9). Each gets its form in its own Feature; until
  // then the stage has rules and writers but nothing can be created in it.
  'ux_ui_design',
  'technical_spec',
  'development_preparation',
  'test_strategy',
  // Release 4 (stages 10 to 12), the same way: rules and writers first, forms with their Features.
  'implementation',
  'qa_validation',
  'acceptance_release',
] as const;
export type Stage = (typeof STAGES)[number];

export const ACTIONS = [
  'view',
  'create',
  'edit',
  'submit',
  'comment',
  'request_changes',
  'approve',
  'reject',
  'reopen',
  'export',
  'administer',
] as const;
export type Action = (typeof ACTIONS)[number];

/** Who writes each stage (spec v0.8 section 3.1 and table 4.1, "Usual owner"). */
const WRITERS: Record<Stage, readonly ProjectRole[]> = {
  business_request: ['requester', 'product_owner'],
  epic: ['product_owner'],
  feature: ['product_owner', 'business_analyst'],
  functional_spec: ['business_analyst'],
  user_story: ['product_owner', 'business_analyst'],
  ux_ui_design: ['ux_designer'],
  technical_spec: ['solution_architect', 'tech_lead'],
  development_preparation: ['tech_lead'],
  test_strategy: ['qa_engineer'],
  // Release 4 (decision Q5 A).
  implementation: ['developer', 'tech_lead'],
  qa_validation: ['qa_engineer'],
  acceptance_release: ['release_owner', 'product_owner'],
};

/** Roles that only view the other stages; they write and comment on their own (stages 10 and 12). */
const VIEW_ONLY: readonly ProjectRole[] = ['developer', 'devops_engineer', 'release_owner'];

const WRITE_ACTIONS: readonly Action[] = ['create', 'edit', 'submit', 'reopen'];
const DECISION_ACTIONS: readonly Action[] = ['approve', 'reject', 'request_changes'];

export interface PermissionFacts {
  /** Project roles of the person on this project (empty if not a member). */
  roles: readonly string[];
  isProjectMember: boolean;
  projectAdmin: boolean;
  tenantAdmin: boolean;
  /** Platform operator using a time-limited support grant: read only. */
  supportAccess: boolean;
}

export type DenyReason =
  | 'NOT_MEMBER'
  | 'STAGE_REQUIRED'
  | 'ROLE_NOT_ALLOWED'
  | 'ADMIN_ONLY'
  | 'APPROVAL_RULES_DECIDE'
  | 'SUPPORT_READ_ONLY';

export type Decision = { allowed: true } | { allowed: false; reason: DenyReason };

const allow: Decision = { allowed: true };
const deny = (reason: DenyReason): Decision => ({ allowed: false, reason });

export function decide(facts: PermissionFacts, action: Action, stage?: Stage): Decision {
  const roles = facts.roles.filter((r): r is ProjectRole => (PROJECT_ROLES as readonly string[]).includes(r));

  // Platform staff helping a customer: they may look, never change anything.
  if (facts.supportAccess) return action === 'view' ? allow : deny('SUPPORT_READ_ONLY');

  // Admin levels never mix with project roles: a tenant admin can manage a
  // project and see who is on it, but not read or write its items.
  if (action === 'administer') {
    return facts.projectAdmin || facts.tenantAdmin ? allow : facts.isProjectMember ? deny('ADMIN_ONLY') : deny('NOT_MEMBER');
  }
  if (!facts.isProjectMember) {
    return facts.tenantAdmin && action === 'view' && stage === undefined ? allow : deny('NOT_MEMBER');
  }

  if (action === 'view' || action === 'export') return allow;
  if (stage === undefined) return deny('STAGE_REQUIRED');

  if (WRITE_ACTIONS.includes(action)) {
    return roles.some((r) => WRITERS[stage].includes(r)) ? allow : deny('ROLE_NOT_ALLOWED');
  }

  if (action === 'comment') {
    const commenters = roles.filter((r) => !VIEW_ONLY.includes(r));
    // A Requester takes part in business requests only.
    const allowed =
      roles.some((r) => WRITERS[stage].includes(r)) || commenters.some((r) => r !== 'requester' || stage === 'business_request');
    return allowed ? allow : deny('ROLE_NOT_ALLOWED');
  }

  if (DECISION_ACTIONS.includes(action)) {
    // Who approves is set by each company's approval rules (Epic 3), plus the
    // two locked rules. A role alone never allows a decision.
    return deny('APPROVAL_RULES_DECIDE');
  }

  return deny('ROLE_NOT_ALLOWED');
}

/** Everything a person may do on a project, for the screen to show or hide. */
export function allowedActions(facts: PermissionFacts) {
  const project = ACTIONS.filter((a) => decide(facts, a).allowed);
  const stages = Object.fromEntries(
    STAGES.map((s) => [s, ACTIONS.filter((a) => decide(facts, a, s).allowed)]),
  ) as Record<Stage, Action[]>;
  return { project, stages };
}
