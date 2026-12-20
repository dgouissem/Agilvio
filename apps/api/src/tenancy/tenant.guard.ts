import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AppRequest } from '../common/request-context.js';
import { isUuid, TenantDb } from '../db/tenant-db.service.js';

export const TENANT_HEADER = 'x-tenant-id';

/**
 * Resolves the active company for a request (ADR 0002).
 *
 * The browser says which company it wants in the X-Tenant-Id header, but that
 * value is never trusted on its own: the server checks that the signed-in
 * person has an active membership there, or, for platform staff, an unexpired
 * support grant (US-111). Unknown company and "not a member" get the same
 * answer, so the API can't be used to discover other companies.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const userId = req.ctx?.userId;
    if (!userId) throw new ForbiddenException({ code: 'NOT_SIGNED_IN' });

    const requested = req.header(TENANT_HEADER);
    if (requested !== undefined && !isUuid(requested)) {
      throw new BadRequestException({ code: 'INVALID_TENANT_ID' });
    }

    const { memberships, grant } = await this.db.withUser(userId, async (tx) => ({
      memberships: await tx.tenantMembership.findMany({
        where: { userId, status: 'active', tenant: { status: 'active' } },
        select: { tenantId: true, tenantAdmin: true },
      }),
      grant:
        requested && req.ctx?.platformOperator
          ? await tx.supportAccessGrant.findFirst({
              where: { tenantId: requested, operatorUserId: userId, revokedAt: null, expiresAt: { gt: new Date() } },
              select: { id: true },
            })
          : null,
    }));

    let chosen: (typeof memberships)[number] | undefined;
    if (requested !== undefined) {
      chosen = memberships.find((m) => m.tenantId === requested);
      if (!chosen && grant) return this.useSupportGrant(req, requested, grant.id);
      if (!chosen) throw new ForbiddenException({ code: 'TENANT_FORBIDDEN' });
    } else if (memberships.length === 1) {
      chosen = memberships[0];
    } else if (memberships.length === 0) {
      throw new ForbiddenException({ code: 'NO_TENANT' });
    } else {
      throw new BadRequestException({ code: 'TENANT_REQUIRED' });
    }

    req.ctx = { ...req.ctx, tenantId: chosen.tenantId, tenantAdmin: chosen.tenantAdmin };
    return true;
  }

  /** Read-only access through a support grant; every view is audited. */
  private async useSupportGrant(req: AppRequest, tenantId: string, grantId: string) {
    if (req.method !== 'GET') throw new ForbiddenException({ code: 'FORBIDDEN', reason: 'SUPPORT_READ_ONLY' });
    await this.db.withTenant({ tenantId, userId: req.ctx!.userId! }, (tx) =>
      this.audit.record(tx, {
        tenantId,
        actorUserId: req.ctx!.userId,
        action: 'support.view',
        recordType: 'Route',
        recordId: req.originalUrl.slice(0, 500),
        correlationId: req.ctx!.correlationId,
        details: { grantId },
      }),
    );
    req.ctx = { ...req.ctx, tenantId, tenantAdmin: false, supportGrantId: grantId };
    return true;
  }
}
