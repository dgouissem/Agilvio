import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { RequestContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { decide, type Action, type Decision, type PermissionFacts, type Stage } from './permissions.js';

/**
 * Loads the facts for a decision and enforces it. A denial is audited, and a
 * person who isn't on a project gets "not found", so projects can't be
 * discovered by guessing IDs.
 */
@Injectable()
export class PermissionService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  /** Facts about the caller on one project, read inside the caller's transaction. */
  async facts(tx: Tx, ctx: RequestContext, projectId: string): Promise<PermissionFacts | null> {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { id: true, members: { where: { userId: ctx.userId }, select: { roles: true, projectAdmin: true } } },
    });
    if (!project) return null;
    const membership = project.members[0];
    return {
      roles: membership?.roles ?? [],
      isProjectMember: Boolean(membership),
      projectAdmin: membership?.projectAdmin ?? false,
      tenantAdmin: ctx.tenantAdmin ?? false,
      supportAccess: Boolean(ctx.supportGrantId),
    };
  }

  /** Throws unless the caller may do `action` on the project (and stage). */
  async assertProject(ctx: RequestContext, projectId: string, action: Action, stage?: Stage): Promise<PermissionFacts> {
    const tenantId = requireTenant(ctx);
    const facts = await this.db.withTenant({ tenantId, userId: ctx.userId }, (tx) => this.facts(tx, ctx, projectId));
    if (!facts) throw new NotFoundException({ code: 'NOT_FOUND' });
    const decision = decide(facts, action, stage);
    if (!decision.allowed) await this.refuse(ctx, decision, action, 'Project', projectId);
    return facts;
  }

  async assertTenant(ctx: RequestContext, action: 'administer' | 'view_people'): Promise<void> {
    const tenantId = requireTenant(ctx);
    if (ctx.supportGrantId && action === 'view_people') return;
    if (ctx.tenantAdmin) return;
    if (action === 'view_people') {
      const isProjectAdmin = await this.db.withTenant({ tenantId, userId: ctx.userId }, (tx) =>
        tx.projectMembership.count({ where: { userId: ctx.userId, projectAdmin: true } }),
      );
      if (isProjectAdmin > 0) return;
    }
    await this.refuse(ctx, { allowed: false, reason: 'ADMIN_ONLY' }, action, 'Tenant', tenantId);
  }

  private async refuse(ctx: RequestContext, decision: Decision, action: string, recordType: string, recordId: string): Promise<never> {
    const reason = decision.allowed ? 'ROLE_NOT_ALLOWED' : decision.reason;
    const tenantId = requireTenant(ctx);
    await this.db.withTenant({ tenantId, userId: ctx.userId }, (tx) =>
      this.audit.record(tx, {
        tenantId,
        actorUserId: ctx.userId,
        action: 'permission.denied',
        recordType,
        recordId,
        outcome: 'denied',
        correlationId: ctx.correlationId,
        details: { action, reason },
      }),
    );
    if (reason === 'NOT_MEMBER') throw new NotFoundException({ code: 'NOT_FOUND' });
    throw new ForbiddenException({ code: 'FORBIDDEN', reason });
  }
}

function requireTenant(ctx: RequestContext): string {
  if (!ctx.tenantId) throw new Error('PermissionService needs TenantGuard to run first');
  return ctx.tenantId;
}
