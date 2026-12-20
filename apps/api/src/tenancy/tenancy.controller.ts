import { Controller, Get, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type RequestContext, type TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { TenantGuard } from './tenant.guard.js';

@Controller()
export class TenancyController {
  constructor(private readonly db: TenantDb) {}

  /** The signed-in person and the companies they can switch to (US-104). */
  @Get('me')
  @NoPermissionNeeded('returns only the caller and their own memberships')
  me(@Ctx() ctx: RequestContext) {
    return this.db.withUser(ctx.userId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: ctx.userId },
        select: { id: true, email: true, displayName: true, preferredLanguage: true, platformOperator: true },
      });
      const memberships = await tx.tenantMembership.findMany({
        where: { userId: ctx.userId, status: 'active', tenant: { status: 'active' } },
        select: {
          tenantAdmin: true,
          tenant: { select: { id: true, name: true, slug: true } },
        },
        orderBy: { tenant: { name: 'asc' } },
      });
      return {
        user,
        tenants: memberships.map((m) => ({ ...m.tenant, tenantAdmin: m.tenantAdmin })),
      };
    });
  }

  /** The active company and its settings (product name, language, logo). */
  @Get('tenant')
  @UseGuards(TenantGuard)
  @NoPermissionNeeded('returns the company the caller was just checked to belong to')
  tenant(@Ctx() ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { id: true, name: true, slug: true, settings: true },
      });
      return { ...tenant, tenantAdmin: ctx.tenantAdmin, supportAccess: Boolean(ctx.supportGrantId) };
    });
  }

  /** The company's active people, to pick project members from. */
  @Get('tenant/members')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'view_people' })
  members(@Ctx() ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const memberships = await tx.tenantMembership.findMany({
        where: { status: 'active' },
        select: { tenantAdmin: true, user: { select: { id: true, email: true, displayName: true } } },
        orderBy: { user: { displayName: 'asc' } },
        take: 500,
      });
      return memberships.map((m) => ({ ...m.user, tenantAdmin: m.tenantAdmin }));
    });
  }
}
