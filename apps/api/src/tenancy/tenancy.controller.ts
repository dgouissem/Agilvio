import { BadRequestException, Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type RequestContext, type TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { TenantGuard } from './tenant.guard.js';
import { languageInput } from '../i18n/languages.js';

@Controller()
export class TenancyController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  /** The caller's own preferences (US-113): interface language. */
  @Put('me/preferences')
  @UseGuards(PermissionGuard)
  @Requires({ on: 'self', action: 'edit' })
  async preferences(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(preferencesInput, body);
    return this.db.global((tx) =>
      tx.user.update({
        where: { id: ctx.userId },
        data: { preferredLanguage: input.preferredLanguage },
        select: { preferredLanguage: true },
      }),
    );
  }

  /** Company branding and default language (US-114). Tenant admins only. */
  @Put('tenant/settings')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  async updateSettings(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    const input = parse(settingsInput, body);
    return this.db.withTenant(ctx, async (tx) => {
      const before = await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
      const after = await tx.tenantSettings.update({ where: { tenantId: ctx.tenantId }, data: input });
      const changed = (Object.keys(input) as (keyof typeof input)[]).filter((k) => before[k] !== after[k]);
      if (changed.length > 0) {
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tenant.settings_changed',
          recordType: 'TenantSettings',
          recordId: ctx.tenantId,
          correlationId: ctx.correlationId,
          details: { changed },
        });
      }
      return after;
    });
  }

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

const preferencesInput = z.object({ preferredLanguage: languageInput.nullable() });

const settingsInput = z.object({
  productName: z.string().trim().min(1).max(100),
  // A link to an image the company hosts. Uploads come with file storage (F2.2).
  logoUrl: z
    .url({ protocol: /^https$/ })
    .max(500)
    .nullable(),
  defaultLanguage: languageInput,
});

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
