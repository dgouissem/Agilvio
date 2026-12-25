import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { NOTIFICATION_KINDS } from '../notifications/email-templates.js';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { APPROVAL_NEEDED, toolsOfEdits } from '../integrations/project-tools/tools.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';

const settingsInput = z.object({
  email: z.partialRecord(z.enum(NOTIFICATION_KINDS), z.boolean()),
});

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
      const tools = await toolsOfEdits(tx, rows);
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
            /** US-1807: the tool an edit was made in. */
            tool: r.kind === APPROVAL_NEEDED ? 'jira' : (r.kind === 'ado_edit' && r.itemId && tools.get(r.itemId)) || null,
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

  /** US-316: which notifications also come by email. In-app ones are always on. */
  @Get('settings')
  @NoPermissionNeeded("returns only the caller's own email choices")
  settings(@Ctx() ctx: TenantContext) {
    return this.db.withTenant(ctx, (tx) => this.readSettings(tx, ctx.userId));
  }

  @Put('settings')
  @Requires({ on: 'self', action: 'edit' })
  saveSettings(@Ctx() ctx: TenantContext, @Body() raw: unknown) {
    const parsed = settingsInput.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    }
    return this.db.withTenant(ctx, async (tx) => {
      for (const [kind, email] of Object.entries(parsed.data.email)) {
        await tx.notificationPreference.upsert({
          where: { tenantId_userId_kind: { tenantId: ctx.tenantId, userId: ctx.userId, kind } },
          create: { tenantId: ctx.tenantId, userId: ctx.userId, kind, email },
          update: { email },
        });
      }
      return this.readSettings(tx, ctx.userId);
    });
  }

  private async readSettings(tx: Tx, userId: string) {
    const off = await tx.notificationPreference.findMany({ where: { userId, email: false }, select: { kind: true } });
    const offKinds = new Set(off.map((o) => o.kind));
    return { email: Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, !offKinds.has(k)])) };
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
