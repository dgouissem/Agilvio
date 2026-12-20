import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { AuditService } from '../audit/audit.service.js';
import { Ctx, type RequestContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';

const MAX_MINUTES = 240;

const openInput = z.object({
  tenantId: z.uuid(),
  reason: z.string().trim().min(10, 'say why, in at least 10 characters').max(500),
  minutes: z.number().int().min(5).max(MAX_MINUTES).default(60),
});

/**
 * Platform operator support access (US-111): read-only, time-limited, with a
 * stated reason. Opening, using and closing it are all audited in the
 * company's own audit log, so the company can see every support visit.
 */
@Controller('support/access')
@UseGuards(PermissionGuard)
export class SupportController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @Requires({ on: 'platform', action: 'support' })
  async open(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const parsed = openInput.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    }
    const input = parsed.data;
    const expiresAt = new Date(Date.now() + input.minutes * 60_000);
    try {
      return await this.db.withTenant({ tenantId: input.tenantId, userId: ctx.userId }, async (tx) => {
        const grant = await tx.supportAccessGrant.create({
          data: { tenantId: input.tenantId, operatorUserId: ctx.userId, reason: input.reason, expiresAt },
          select: { id: true, tenantId: true, expiresAt: true },
        });
        await this.audit.record(tx, {
          tenantId: input.tenantId,
          actorUserId: ctx.userId,
          action: 'support.access_opened',
          recordType: 'SupportAccessGrant',
          recordId: grant.id,
          correlationId: ctx.correlationId,
          details: { reason: input.reason, expiresAt: expiresAt.toISOString() },
        });
        return grant;
      });
    } catch (error) {
      // Unknown company: the foreign key fails. Same answer as any refusal.
      if ((error as { code?: string }).code === 'P2003') throw new NotFoundException({ code: 'NOT_FOUND' });
      throw error;
    }
  }

  @Get()
  @Requires({ on: 'platform', action: 'support' })
  mine(@Ctx() ctx: RequestContext) {
    return this.db.withUser(ctx.userId, (tx) =>
      tx.supportAccessGrant.findMany({
        where: { operatorUserId: ctx.userId },
        select: { id: true, tenantId: true, reason: true, expiresAt: true, revokedAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  }

  @Post(':id/close')
  @Requires({ on: 'platform', action: 'support' })
  async close(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const grant = await this.db.withUser(ctx.userId, (tx) =>
      tx.supportAccessGrant.findFirst({ where: { id, operatorUserId: ctx.userId }, select: { tenantId: true, revokedAt: true } }),
    );
    if (!grant) throw new NotFoundException({ code: 'NOT_FOUND' });
    if (grant.revokedAt) return { id, closed: true };
    await this.db.withTenant({ tenantId: grant.tenantId, userId: ctx.userId }, async (tx) => {
      await tx.supportAccessGrant.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, {
        tenantId: grant.tenantId,
        actorUserId: ctx.userId,
        action: 'support.access_closed',
        recordType: 'SupportAccessGrant',
        recordId: id,
        correlationId: ctx.correlationId,
      });
    });
    return { id, closed: true };
  }
}
