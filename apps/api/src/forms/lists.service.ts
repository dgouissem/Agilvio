import { BadRequestException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { DEFAULT_TENANT_LISTS, TENANT_LIST_KEYS, type ListEntry } from './choices.js';
import { validBranchPattern } from './branch-pattern.js';
import type { TenantListKey } from './types.js';

const entriesInput = z.object({
  entries: z
    .array(
      z.object({
        /** Kept when an entry is renamed, so drafts that ticked it stay ticked. */
        key: z.string().max(40).optional(),
        label: z.string().trim().min(1).max(200),
      }),
    )
    .max(50),
});

export type TenantLists = Record<TenantListKey, ListEntry[]>;

/**
 * A company's own lists used by the forms: strategic goals and Definition
 * of Ready (US-204). Drafts use the current lists; a version keeps a copy
 * once it leaves Draft (F2.4), so approved versions never change.
 */
@Injectable()
export class ListsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  async read(tx: Tx): Promise<TenantLists> {
    const rows = await tx.tenantList.findMany();
    const lists = structuredClone(DEFAULT_TENANT_LISTS);
    for (const row of rows) lists[row.key as TenantListKey] = row.entries as unknown as ListEntry[];
    return lists;
  }

  get(ctx: TenantContext) {
    return this.db.withTenant(ctx, (tx) => this.read(tx));
  }

  /** The company's branch name pattern for development plans (US-1103). */
  async branchPattern(tx: Tx): Promise<string> {
    const row = await tx.tenantSettings.findFirst({ select: { branchPattern: true } });
    return row?.branchPattern ?? 'feature/{code}-*';
  }

  getBranchPattern(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => ({ pattern: await this.branchPattern(tx) }));
  }

  async saveBranchPattern(ctx: TenantContext, raw: unknown) {
    const parsed = patternInput.safeParse(raw);
    if (!parsed.success || !validBranchPattern(parsed.data.pattern)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'pattern', message: 'BRANCH_PATTERN_INVALID' }] });
    }
    const pattern = parsed.data.pattern;
    return this.db.withTenant(ctx, async (tx) => {
      const before = await this.branchPattern(tx);
      await tx.tenantSettings.update({ where: { tenantId: ctx.tenantId }, data: { branchPattern: pattern } });
      if (before !== pattern) {
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tenant.branch_pattern_changed',
          recordType: 'TenantSettings',
          recordId: null,
          correlationId: ctx.correlationId,
          details: { from: before, to: pattern },
        });
      }
      return { pattern };
    });
  }

  async save(ctx: TenantContext, key: string, raw: unknown): Promise<TenantLists> {
    if (!(TENANT_LIST_KEYS as string[]).includes(key)) throw new BadRequestException({ code: 'UNKNOWN_LIST' });
    const parsed = entriesInput.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    const listKey = key as TenantListKey;
    return this.db.withTenant(ctx, async (tx) => {
      const current = (await this.read(tx))[listKey];
      const known = new Set(current.map((e) => e.key));
      const used = new Set<string>();
      const entries: ListEntry[] = parsed.data.entries.map((e) => {
        const keep = e.key && known.has(e.key) && !used.has(e.key) ? e.key : newKey();
        used.add(keep);
        return { key: keep, label: e.label };
      });
      await tx.tenantList.upsert({
        where: { tenantId_key: { tenantId: ctx.tenantId, key: listKey } },
        update: { entries: entries as object[], updatedById: ctx.userId },
        create: { tenantId: ctx.tenantId, key: listKey, entries: entries as object[], updatedById: ctx.userId },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'list.changed',
        recordType: 'TenantList',
        recordId: null,
        correlationId: ctx.correlationId,
        details: { list: listKey, entries: entries.length },
      });
      return this.read(tx);
    });
  }
}

const patternInput = z.object({ pattern: z.string().trim() });

function newKey() {
  return `c-${randomBytes(5).toString('hex')}`;
}
