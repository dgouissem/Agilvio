import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { LINK_CHECKER } from '../tokens.js';
import { ItemsService, parse } from './items.service.js';
import type { LinkChecker } from './link-checker.js';

const checkInput = z.object({ url: z.string().trim().min(1).max(500) });

/** An answer younger than this is reused rather than asking again. */
const REUSE_MS = 30_000;

/** The outside links of a draft: every "url" column of its tables. */
export function outsideLinks(data: Record<string, unknown>, tableKeys: string[]): string[] {
  const urls = new Set<string>();
  for (const key of tableKeys) {
    const rows = data[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const url = (row as Record<string, unknown> | null)?.url;
      if (typeof url === 'string' && url.trim()) urls.add(url.trim());
    }
  }
  return [...urls];
}

/**
 * US-903: whether each design link answers. Only links saved in the item's
 * draft can be checked, so the platform never calls an address that is not
 * part of the work.
 */
@Injectable()
export class LinkChecksService {
  constructor(
    private readonly db: TenantDb,
    private readonly items: ItemsService,
    @Inject(LINK_CHECKER) private readonly checker: LinkChecker,
  ) {}

  async list(ctx: TenantContext, projectId: string, itemId: string) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      await this.items.load(tx, projectId, itemId);
      const rows = await tx.linkCheck.findMany({
        where: { itemId },
        select: { url: true, ok: true, reason: true, status: true, checkedAt: true },
        orderBy: { url: 'asc' },
      });
      return { checks: rows };
    });
  }

  async check(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const { url } = parse(checkInput, raw);
    const { version, form } = await this.items.assertEditor(ctx, projectId, itemId);
    const tables = form.fields.filter((f) => f.type === 'repeatable' && f.columns.some((c) => c.key === 'url')).map((f) => f.key);
    const saved = outsideLinks((version.data ?? {}) as Record<string, unknown>, tables);
    if (!saved.includes(url)) throw new BadRequestException({ code: 'LINK_NOT_SAVED' });

    const recent = await this.db.withTenant(ctx, (tx) =>
      tx.linkCheck.findUnique({ where: { tenantId_itemId_url: { tenantId: ctx.tenantId, itemId, url } } }),
    );
    if (recent && Date.now() - recent.checkedAt.getTime() < REUSE_MS) return this.view(recent);

    const answer = await this.checker.check(url);
    const values = {
      ok: answer.ok,
      reason: answer.ok ? null : (answer.reason ?? 'NO_ANSWER'),
      status: answer.status ?? null,
      checkedById: ctx.userId,
      checkedAt: new Date(),
    };
    const row = await this.db.withTenant(ctx, (tx) =>
      tx.linkCheck.upsert({
        where: { tenantId_itemId_url: { tenantId: ctx.tenantId, itemId, url } },
        create: { tenantId: ctx.tenantId, itemId, url, ...values },
        update: values,
      }),
    );
    return this.view(row);
  }

  private view(row: { url: string; ok: boolean; reason: string | null; status: number | null; checkedAt: Date }) {
    return { url: row.url, ok: row.ok, reason: row.reason, status: row.status, checkedAt: row.checkedAt };
  }
}
