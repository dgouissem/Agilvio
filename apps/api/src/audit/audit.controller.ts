import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';

const query = z.object({
  actorUserId: z.uuid().optional(),
  recordType: z.string().max(100).optional(),
  recordId: z.string().max(500).optional(),
  action: z.string().max(100).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/**
 * The company's audit log for tenant admins (US-112). Read only: the API has
 * no route that changes an event, and the database refuses it anyway.
 */
@Controller('audit-events')
@UseGuards(TenantGuard, PermissionGuard)
export class AuditController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  @Requires({ on: 'tenant', action: 'administer' })
  list(@Ctx() ctx: TenantContext, @Query() raw: Record<string, string>) {
    const parsed = query.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    }
    const q = parsed.data;
    const where: Prisma.AuditEventWhereInput = {
      actorUserId: q.actorUserId,
      recordType: q.recordType,
      recordId: q.recordId,
      action: q.action,
      createdAt: {
        gte: q.from ? new Date(`${q.from}T00:00:00Z`) : undefined,
        // "to" includes the whole day
        lt: q.to ? new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000) : undefined,
      },
    };

    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.auditEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        select: {
          id: true,
          createdAt: true,
          actorUserId: true,
          action: true,
          recordType: true,
          recordId: true,
          outcome: true,
          correlationId: true,
          details: true,
        },
      });
      const page = rows.slice(0, q.limit);
      const actorIds = [...new Set(page.map((e) => e.actorUserId).filter((id): id is string => Boolean(id)))];
      // Actor names: only people who belong to this company are named.
      const people = await tx.tenantMembership.findMany({
        where: { userId: { in: actorIds } },
        select: { user: { select: { id: true, displayName: true, email: true } } },
      });
      const names = new Map(people.map((p) => [p.user.id, p.user]));
      return {
        events: page.map((e) => ({ ...e, actor: e.actorUserId ? (names.get(e.actorUserId) ?? null) : null })),
        nextCursor: rows.length > q.limit ? page[page.length - 1]?.id : null,
      };
    });
  }
}
