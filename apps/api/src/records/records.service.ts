import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import { decide, STAGES, type Stage } from '../access/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ItemsService } from '../items/items.service.js';
import { parentIds } from '../items/parents.js';

export const RECORD_KINDS = ['risk', 'dependency', 'decision'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
const LEVELS = ['low', 'medium', 'high'] as const;

/** Codes are per company, like item codes: RISK-0001, DEP-0001, DEC-0001. */
const PREFIX: Record<RecordKind, string> = { risk: 'RISK', dependency: 'DEP', decision: 'DEC' };

const fields = {
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullish(),
  ownerId: z.uuid().nullish(),
  likelihood: z.enum(LEVELS).nullish(),
  impact: z.enum(LEVELS).nullish(),
  mitigation: z.string().trim().max(2000).nullish(),
  /** Dependency: needed by. Decision: decided on. */
  dueDate: z.iso.date().nullish(),
};

const createInput = z.object({ kind: z.enum(RECORD_KINDS), ...fields });
const updateInput = z.object({ ...fields, title: fields.title.optional(), status: z.enum(['open', 'closed']).optional() });

const RECORD_FIELDS = {
  id: true,
  kind: true,
  code: true,
  title: true,
  description: true,
  status: true,
  ownerId: true,
  likelihood: true,
  impact: true,
  mitigation: true,
  dueDate: true,
  createdAt: true,
  updatedAt: true,
} as const;

type AuditDetails = Parameters<AuditService['record']>[1]['details'];

/** How far up the Epic → Feature → story chain inherited records are looked for. */
const MAX_DEPTH = 4;

/**
 * Risks, dependencies and decisions as shared records of a project (US-407).
 * A record is linked to the items it affects and shows on each of them, and
 * on their children: a risk raised on an Epic shows on its Features and
 * their stories. Records change over time (mitigated, closed) independently
 * of the approved versions of the items they touch.
 */
@Injectable()
export class RecordsService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly items: ItemsService,
  ) {}

  /** Every record of the project, to link an existing one. */
  async list(ctx: TenantContext, projectId: string) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.projectRecord.findMany({
        where: { projectId },
        select: { ...RECORD_FIELDS, links: { select: { item: { select: { id: true, code: true, title: true } } } } },
        orderBy: [{ kind: 'asc' }, { code: 'asc' }],
      });
      const named = await this.withNames(tx, rows);
      return named.map(({ links, ...r }) => ({ ...r, items: links.map((l) => l.item) }));
    });
  }

  /** Records linked to the item, and those it inherits from its parents. */
  async forItem(ctx: TenantContext, projectId: string, itemId: string) {
    const facts = await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const item = await this.itemOf(tx, projectId, itemId);
      const direct = await this.linkedTo(tx, [itemId]);
      const ancestors = await this.ancestors(tx, projectId, itemId);
      const fromParents = await this.linkedTo(tx, [...ancestors.keys()]);
      const seen = new Set(direct.map((r) => r.id));
      const inherited = new Map<string, { record: (typeof fromParents)[number]; via: { id: string; code: string; title: string }[] }>();
      for (const r of fromParents) {
        if (seen.has(r.id)) continue;
        const entry = inherited.get(r.id) ?? { record: r, via: [] };
        entry.via.push(ancestors.get(r.itemId)!);
        inherited.set(r.id, entry);
      }
      const strip = <T extends { itemId: string }>({ itemId: _, ...r }: T) => r;
      return {
        direct: (await this.withNames(tx, direct)).map(strip),
        inherited: await Promise.all(
          [...inherited.values()].map(async ({ record, via }) => ({ ...strip((await this.withNames(tx, [record]))[0]), via })),
        ),
        /** Whether this person may add, change and link records on this item. */
        canEdit: decide(facts, 'edit', item.stage as Stage).allowed,
      };
    });
  }

  /** A new record, linked to the item it was raised on. */
  async create(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(createInput, raw);
    const item = await this.assertItemEditor(ctx, projectId, itemId);
    if (input.kind !== 'risk' && (input.likelihood || input.impact || input.mitigation)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'likelihood', code: 'RISK_ONLY' }] });
    }
    return this.db.withTenant(ctx, async (tx) => {
      await this.assertOwner(tx, projectId, input.ownerId);
      const code = await this.nextCode(tx, ctx.tenantId, PREFIX[input.kind]);
      const record = await tx.projectRecord.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          kind: input.kind,
          code,
          title: input.title,
          description: input.description || null,
          ownerId: input.ownerId ?? null,
          likelihood: input.likelihood ?? null,
          impact: input.impact ?? null,
          mitigation: input.mitigation || null,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          createdById: ctx.userId,
        },
        select: RECORD_FIELDS,
      });
      await tx.recordLink.create({ data: { tenantId: ctx.tenantId, recordId: record.id, itemId, linkedById: ctx.userId } });
      await this.record(tx, ctx, { action: 'record.created', recordId: record.id, details: { code, kind: input.kind, item: item.code } });
      return (await this.withNames(tx, [record]))[0];
    });
  }

  /** Changes a record; any writer of the project may, as records are shared. */
  async update(ctx: TenantContext, projectId: string, recordId: string, raw: unknown) {
    const input = parse(updateInput, raw);
    await this.assertWriter(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const current = await tx.projectRecord.findFirst({ where: { id: recordId, projectId }, select: { kind: true, code: true } });
      if (!current) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (current.kind !== 'risk' && (input.likelihood || input.impact || input.mitigation)) {
        throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'likelihood', code: 'RISK_ONLY' }] });
      }
      await this.assertOwner(tx, projectId, input.ownerId);
      const data = {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description || null } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.likelihood !== undefined ? { likelihood: input.likelihood } : {}),
        ...(input.impact !== undefined ? { impact: input.impact } : {}),
        ...(input.mitigation !== undefined ? { mitigation: input.mitigation || null } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate ? new Date(input.dueDate) : null } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      };
      const record = await tx.projectRecord.update({ where: { id: recordId }, data, select: RECORD_FIELDS });
      await this.record(tx, ctx, {
        action: input.status === 'closed' ? 'record.closed' : 'record.updated',
        recordId,
        details: { code: current.code, changed: Object.keys(data) },
      });
      return (await this.withNames(tx, [record]))[0];
    });
  }

  /** Links an existing record of the project to one more item. */
  async link(ctx: TenantContext, projectId: string, itemId: string, recordId: string) {
    const item = await this.assertItemEditor(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const record = await tx.projectRecord.findFirst({ where: { id: recordId, projectId }, select: { code: true } });
      if (!record) throw new NotFoundException({ code: 'NOT_FOUND' });
      const exists = await tx.recordLink.findUnique({ where: { recordId_itemId: { recordId, itemId } } });
      if (exists) throw new ConflictException({ code: 'ALREADY_LINKED' });
      await tx.recordLink.create({ data: { tenantId: ctx.tenantId, recordId, itemId, linkedById: ctx.userId } });
      await this.record(tx, ctx, { action: 'record.linked', recordId, details: { code: record.code, item: item.code } });
      return { linked: true };
    });
  }

  /** Removes the link; the record itself stays on record. */
  async unlink(ctx: TenantContext, projectId: string, itemId: string, recordId: string) {
    const item = await this.assertItemEditor(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const record = await tx.projectRecord.findFirst({ where: { id: recordId, projectId }, select: { code: true } });
      if (!record) throw new NotFoundException({ code: 'NOT_FOUND' });
      const removed = await tx.recordLink.deleteMany({ where: { recordId, itemId } });
      if (!removed.count) throw new NotFoundException({ code: 'NOT_FOUND' });
      await this.record(tx, ctx, { action: 'record.unlinked', recordId, details: { code: record.code, item: item.code } });
      return { linked: false };
    });
  }

  /**
   * The item's parents, their parents and so on, through the current
   * version of each one's link fields: id → code and title.
   */
  private async ancestors(tx: Tx, projectId: string, itemId: string) {
    const found = new Map<string, { id: string; code: string; title: string }>();
    let frontier = [itemId];
    for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
      const items = await tx.item.findMany({
        where: { projectId, id: { in: frontier } },
        select: { stage: true, versions: { orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
      });
      const next = [...new Set(items.flatMap((i) => parentIds(i.stage, i.versions[0]?.data)))].filter((id) => id !== itemId && !found.has(id));
      const parents = await tx.item.findMany({ where: { projectId, id: { in: next } }, select: { id: true, code: true, title: true } });
      for (const p of parents) found.set(p.id, p);
      frontier = parents.map((p) => p.id);
    }
    return found;
  }

  private async linkedTo(tx: Tx, itemIds: string[]) {
    if (!itemIds.length) return [];
    const links = await tx.recordLink.findMany({
      where: { itemId: { in: itemIds } },
      select: { itemId: true, record: { select: RECORD_FIELDS } },
      orderBy: { linkedAt: 'asc' },
    });
    return links.map((l) => ({ ...l.record, itemId: l.itemId }));
  }

  private async withNames<T extends { ownerId: string | null; dueDate: Date | null }>(tx: Tx, rows: T[]) {
    const ids = [...new Set(rows.flatMap((r) => (r.ownerId ? [r.ownerId] : [])))];
    const people = ids.length ? await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } }) : [];
    const names = new Map(people.map((p) => [p.id, p.displayName]));
    return rows.map((r) => ({
      ...r,
      dueDate: r.dueDate ? r.dueDate.toISOString().slice(0, 10) : null,
      ownerName: r.ownerId ? (names.get(r.ownerId) ?? null) : null,
    }));
  }

  /** Linking to an item needs the right to edit that item's stage. */
  private async assertItemEditor(ctx: TenantContext, projectId: string, itemId: string) {
    const item = await this.db.withTenant(ctx, (tx) => this.itemOf(tx, projectId, itemId));
    await this.permissions.assertProject(ctx, projectId, 'edit', item.stage as Stage);
    return item;
  }

  /** Changing a shared record needs the right to edit some stage of the project. */
  private async assertWriter(ctx: TenantContext, projectId: string) {
    const facts = await this.items.assertReader(ctx, projectId);
    const stage = STAGES.find((s) => decide(facts, 'edit', s).allowed);
    // Ask again for the first stage, so a refusal is audited like any other.
    await this.permissions.assertProject(ctx, projectId, 'edit', stage ?? STAGES[0]);
  }

  private async assertOwner(tx: Tx, projectId: string, ownerId: string | null | undefined) {
    if (!ownerId) return;
    const member = await tx.projectMembership.findFirst({ where: { projectId, userId: ownerId }, select: { userId: true } });
    if (!member) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'ownerId', code: 'NOT_A_MEMBER' }] });
  }

  private async itemOf(tx: Tx, projectId: string, itemId: string) {
    const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, stage: true, code: true } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
    return item;
  }

  private async nextCode(tx: Tx, tenantId: string, prefix: string) {
    const [{ last }] = await tx.$queryRaw<{ last: number }[]>`
      INSERT INTO item_counters (tenant_id, prefix, last) VALUES (${tenantId}::uuid, ${prefix}, 1)
      ON CONFLICT (tenant_id, prefix) DO UPDATE SET last = item_counters.last + 1
      RETURNING last`;
    return `${prefix}-${String(last).padStart(4, '0')}`;
  }

  private record(tx: Tx, ctx: TenantContext, event: { action: string; recordId: string; details: AuditDetails }) {
    return this.audit.record(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      recordType: 'ProjectRecord',
      correlationId: ctx.correlationId,
      ...event,
    });
  }
}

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
