import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';

/**
 * The caller's own notifications in the current company (US-216). Each
 * query is limited to the caller, so nobody reads another person's list.
 */
@Controller('notifications')
@UseGuards(TenantGuard, PermissionGuard)
export class NotificationsController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  @NoPermissionNeeded("returns only the caller's own notifications")
  list(@Ctx() ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.notification.findMany({
        where: { userId: ctx.userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      const [people, items, comments, unread] = await Promise.all([
        tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.actorId))] } }, select: { id: true, displayName: true } }),
        tx.item.findMany({
          where: { id: { in: [...new Set(rows.flatMap((r) => (r.itemId ? [r.itemId] : [])))] } },
          select: { id: true, projectId: true, code: true, title: true },
        }),
        tx.comment.findMany({
          where: { id: { in: rows.flatMap((r) => (r.commentId ? [r.commentId] : [])) } },
          select: { id: true, body: true, field: true },
        }),
        tx.notification.count({ where: { userId: ctx.userId, readAt: null } }),
      ]);
      const names = new Map(people.map((p) => [p.id, p.displayName]));
      const itemById = new Map(items.map((i) => [i.id, i]));
      const commentById = new Map(comments.map((c) => [c.id, c]));
      return {
        unread,
        notifications: rows.map((r) => {
          const comment = r.commentId ? commentById.get(r.commentId) : undefined;
          return {
            id: r.id,
            kind: r.kind,
            actorName: names.get(r.actorId) ?? null,
            item: r.itemId ? (itemById.get(r.itemId) ?? null) : null,
            commentId: r.commentId,
            field: comment?.field ?? null,
            excerpt: comment ? comment.body.slice(0, 140) : null,
            readAt: r.readAt,
            createdAt: r.createdAt,
          };
        }),
      };
    });
  }

  @Post(':notificationId/read')
  @Requires({ on: 'self', action: 'edit' })
  read(@Ctx() ctx: TenantContext, @Param('notificationId', ParseUUIDPipe) id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const updated = await tx.notification.updateMany({ where: { id, userId: ctx.userId, readAt: null }, data: { readAt: new Date() } });
      if (!updated.count && !(await tx.notification.count({ where: { id, userId: ctx.userId } }))) {
        throw new NotFoundException({ code: 'NOT_FOUND' });
      }
      return { ok: true };
    });
  }

  @Post('read-all')
  @Requires({ on: 'self', action: 'edit' })
  readAll(@Ctx() ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const updated = await tx.notification.updateMany({ where: { userId: ctx.userId, readAt: null }, data: { readAt: new Date() } });
      return { marked: updated.count };
    });
  }
}
