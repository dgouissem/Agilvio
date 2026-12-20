import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { AppRequest } from '../common/request-context.js';
import { isUuid, TenantDb } from '../db/tenant-db.service.js';

export const TENANT_HEADER = 'x-tenant-id';

/**
 * Resolves the active company for a request (ADR 0002).
 *
 * The browser says which company it wants in the X-Tenant-Id header, but that
 * value is never trusted on its own: the server checks that the signed-in
 * person has an active membership there. Unknown company and "not a member"
 * get the same answer, so the API can't be used to discover other companies.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly db: TenantDb) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const userId = req.ctx?.userId;
    if (!userId) throw new ForbiddenException({ code: 'NOT_SIGNED_IN' });

    const requested = req.header(TENANT_HEADER);
    const memberships = await this.db.withUser(userId, (tx) =>
      tx.tenantMembership.findMany({
        where: { userId, status: 'active', tenant: { status: 'active' } },
        select: { tenantId: true, tenantAdmin: true },
      }),
    );

    let chosen: (typeof memberships)[number] | undefined;
    if (requested !== undefined) {
      if (!isUuid(requested)) throw new BadRequestException({ code: 'INVALID_TENANT_ID' });
      chosen = memberships.find((m) => m.tenantId === requested);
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
}
