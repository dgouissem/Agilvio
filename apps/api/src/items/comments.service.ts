import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import type { Stage } from '../access/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ItemsService } from './items.service.js';

const addInput = z.object({
  body: z.string().trim().min(1).max(4000),
  /** A form field key; left out for a comment on the whole item. */
  field: z.string().max(80).optional(),
  /** The comment this one answers. */
  parentId: z.string().uuid().optional(),
  /** People mentioned with @; they get a notification (US-216). */
  mentionIds: z.array(z.string().uuid()).max(20).default([]),
});

const COMMENT_FIELDS = {
  id: true,
  versionNumber: true,
  field: true,
  parentId: true,
  body: true,
  authorId: true,
  mentionIds: true,
  resolvedAt: true,
  resolvedById: true,
  createdAt: true,
} as const;

/**
 * Comments on an item, on the whole item or on one field (US-215), with
 * @mentions that notify colleagues (US-216). Who may comment follows the
 * permission rules: writers and reviewers of the stage, not view-only roles.
 */
@Injectable()
export class CommentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly items: ItemsService,
  ) {}

  async list(ctx: TenantContext, projectId: string, itemId: string) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      await this.itemOf(tx, projectId, itemId);
      const rows = await tx.comment.findMany({ where: { itemId }, select: COMMENT_FIELDS, orderBy: { createdAt: 'asc' } });
      return this.withNames(tx, rows);
    });
  }

  async add(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(addInput, raw);
    await this.assertCommenter(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item, version, form } = await this.items.load(tx, projectId, itemId);
      let field = input.field ?? null;
      if (input.parentId) {
        const parent = await tx.comment.findFirst({ where: { id: input.parentId, itemId }, select: { field: true, parentId: true } });
        if (!parent) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'parentId', code: 'NOT_FOUND' }] });
        if (parent.parentId) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'parentId', code: 'REPLY_TO_REPLY' }] });
        // A reply sits with the comment it answers.
        field = parent.field;
      } else if (field !== null && !form.fields.some((f) => f.key === field)) {
        throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'field', code: 'UNKNOWN_FIELD' }] });
      }

      // Only active members of the project can be mentioned.
      const members = await tx.projectMembership.findMany({
        where: { projectId, membership: { status: 'active' } },
        select: { userId: true },
      });
      const memberIds = new Set(members.map((m) => m.userId));
      const mentionIds = [...new Set(input.mentionIds)];
      const strangers = mentionIds.filter((id) => !memberIds.has(id));
      if (strangers.length) {
        throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'mentionIds', code: 'NOT_A_MEMBER' }] });
      }

      const comment = await tx.comment.create({
        data: {
          tenantId: ctx.tenantId,
          itemId,
          versionNumber: version.number,
          field,
          parentId: input.parentId ?? null,
          body: input.body,
          authorId: ctx.userId,
          mentionIds,
        },
        select: COMMENT_FIELDS,
      });
      const notified = mentionIds.filter((id) => id !== ctx.userId);
      if (notified.length) {
        await tx.notification.createMany({
          data: notified.map((userId) => ({
            tenantId: ctx.tenantId,
            userId,
            kind: 'mention',
            actorId: ctx.userId,
            itemId,
            commentId: comment.id,
          })),
        });
      }
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'comment.added',
        recordType: 'Comment',
        recordId: comment.id,
        correlationId: ctx.correlationId,
        details: { code: item.code, field, mentioned: notified.length },
      });
      return (await this.withNames(tx, [comment]))[0];
    });
  }

  /** Resolve (done) or reopen (not done after all) a comment thread. */
  async setResolved(ctx: TenantContext, projectId: string, itemId: string, commentId: string, resolved: boolean) {
    await this.assertCommenter(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item } = await this.itemOf(tx, projectId, itemId);
      const comment = await tx.comment.findFirst({ where: { id: commentId, itemId }, select: { parentId: true, resolvedAt: true } });
      if (!comment) throw new NotFoundException({ code: 'NOT_FOUND' });
      // Threads are resolved as a whole, at their first comment.
      if (comment.parentId) throw new ConflictException({ code: 'RESOLVE_THREAD_START' });
      if (!!comment.resolvedAt !== resolved) {
        await tx.comment.update({
          where: { id: commentId },
          data: resolved ? { resolvedAt: new Date(), resolvedById: ctx.userId } : { resolvedAt: null, resolvedById: null },
        });
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: resolved ? 'comment.resolved' : 'comment.reopened',
          recordType: 'Comment',
          recordId: commentId,
          correlationId: ctx.correlationId,
          details: { code: item.code },
        });
      }
      const row = await tx.comment.findUniqueOrThrow({ where: { id: commentId }, select: COMMENT_FIELDS });
      return (await this.withNames(tx, [row]))[0];
    });
  }

  private async assertCommenter(ctx: TenantContext, projectId: string, itemId: string) {
    const stage = await this.db.withTenant(ctx, async (tx) => (await this.itemOf(tx, projectId, itemId)).item.stage as Stage);
    await this.permissions.assertProject(ctx, projectId, 'comment', stage);
  }

  private async itemOf(tx: Tx, projectId: string, itemId: string) {
    const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, stage: true, code: true } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
    return { item };
  }

  private async withNames<T extends { authorId: string; resolvedById: string | null }>(tx: Tx, rows: T[]) {
    const ids = [...new Set(rows.flatMap((r) => [r.authorId, r.resolvedById ?? []].flat()))];
    const people = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } });
    const names = new Map(people.map((p) => [p.id, p.displayName]));
    return rows.map((r) => ({
      ...r,
      authorName: names.get(r.authorId) ?? null,
      resolvedByName: r.resolvedById ? (names.get(r.resolvedById) ?? null) : null,
    }));
  }
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw ?? {});
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
