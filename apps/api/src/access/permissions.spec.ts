/** US-110: the permission rules, role by role (spec v0.8 section 3). */
import { describe, expect, it } from 'vitest';
import { allowedActions, decide, type PermissionFacts } from './permissions.js';

const member = (roles: string[], extra: Partial<PermissionFacts> = {}): PermissionFacts => ({
  roles,
  isProjectMember: true,
  projectAdmin: false,
  tenantAdmin: false,
  supportAccess: false,
  ...extra,
});

describe('who writes each stage', () => {
  it.each([
    ['requester', 'business_request', true],
    ['requester', 'epic', false],
    ['product_owner', 'business_request', true],
    ['product_owner', 'epic', true],
    ['product_owner', 'feature', true],
    ['product_owner', 'functional_spec', false],
    ['product_owner', 'user_story', true],
    ['business_analyst', 'epic', false],
    ['business_analyst', 'feature', true],
    ['business_analyst', 'functional_spec', true],
    ['business_analyst', 'user_story', true],
    ['sponsor', 'epic', false],
    ['solution_architect', 'functional_spec', false],
    ['developer', 'user_story', false],
  ] as const)('%s creating %s: %s', (role, stage, expected) => {
    for (const action of ['create', 'edit', 'submit', 'reopen'] as const) {
      expect(decide(member([role]), action, stage).allowed).toBe(expected);
    }
  });
});

describe('comments', () => {
  it('view-only roles can not comment', () => {
    for (const role of ['developer', 'devops_engineer', 'release_owner']) {
      expect(decide(member([role]), 'comment', 'feature')).toEqual({ allowed: false, reason: 'ROLE_NOT_ALLOWED' });
    }
  });

  it('reviewing roles can comment', () => {
    for (const role of ['scrum_master', 'ux_designer', 'tech_lead', 'qa_engineer', 'stakeholder', 'solution_architect', 'sponsor']) {
      expect(decide(member([role]), 'comment', 'functional_spec').allowed).toBe(true);
    }
  });

  it('a Requester comments on business requests only', () => {
    expect(decide(member(['requester']), 'comment', 'business_request').allowed).toBe(true);
    expect(decide(member(['requester']), 'comment', 'epic').allowed).toBe(false);
  });
});

describe('approvals', () => {
  it('a role alone never allows approving, rejecting or requesting changes', () => {
    const everyone = member(['product_owner', 'sponsor', 'solution_architect'], { projectAdmin: true, tenantAdmin: true });
    for (const action of ['approve', 'reject', 'request_changes'] as const) {
      expect(decide(everyone, action, 'epic')).toEqual({ allowed: false, reason: 'APPROVAL_RULES_DECIDE' });
    }
  });
});

describe('admin levels never mix with project roles', () => {
  const tenantAdminOnly = member([], { isProjectMember: false, tenantAdmin: true });

  it('a tenant admin manages and sees any project, but not its items', () => {
    expect(decide(tenantAdminOnly, 'administer').allowed).toBe(true);
    expect(decide(tenantAdminOnly, 'view').allowed).toBe(true);
    expect(decide(tenantAdminOnly, 'view', 'epic').allowed).toBe(false);
    expect(decide(tenantAdminOnly, 'create', 'business_request').allowed).toBe(false);
  });

  it('a project admin with no role manages members but writes nothing', () => {
    const admin = member([], { projectAdmin: true });
    expect(decide(admin, 'administer').allowed).toBe(true);
    expect(decide(admin, 'create', 'epic').allowed).toBe(false);
  });

  it('a member who is not admin can not manage the project', () => {
    expect(decide(member(['product_owner']), 'administer')).toEqual({ allowed: false, reason: 'ADMIN_ONLY' });
  });
});

describe('outsiders and support', () => {
  it('someone not on the project can do nothing, and is told "not member"', () => {
    const outsider = member(['product_owner'], { isProjectMember: false });
    for (const action of ['view', 'create', 'administer'] as const) {
      expect(decide(outsider, action, 'epic')).toEqual({ allowed: false, reason: 'NOT_MEMBER' });
    }
  });

  it('platform support can only look', () => {
    const support = member([], { isProjectMember: false, supportAccess: true });
    expect(decide(support, 'view', 'epic').allowed).toBe(true);
    expect(decide(support, 'administer')).toEqual({ allowed: false, reason: 'SUPPORT_READ_ONLY' });
    expect(decide(support, 'export', 'epic')).toEqual({ allowed: false, reason: 'SUPPORT_READ_ONLY' });
  });

  it('stage actions need a stage', () => {
    expect(decide(member(['product_owner']), 'create')).toEqual({ allowed: false, reason: 'STAGE_REQUIRED' });
  });

  it('ignores role keys that do not exist', () => {
    expect(decide(member(['superuser']), 'create', 'epic').allowed).toBe(false);
  });
});

describe('allowedActions', () => {
  it('lists what the screen may offer', () => {
    const result = allowedActions(member(['business_analyst']));
    expect(result.project).toEqual(['view', 'export']);
    expect(result.stages.functional_spec).toEqual(['view', 'create', 'edit', 'submit', 'comment', 'reopen', 'export']);
    expect(result.stages.epic).toEqual(['view', 'comment', 'export']);
  });
});
