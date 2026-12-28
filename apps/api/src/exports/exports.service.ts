import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import { STAGES, type Stage } from '../access/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ListsService, type TenantLists } from '../forms/lists.service.js';
import { CODE_PREFIX, formVersion } from '../forms/registry.js';
import type { ExportInput, ExportItem, Language } from './model.js';
import { LATEST_TEMPLATE } from './templates/index.js';
import { languageInput } from '../i18n/languages.js';

const exportInput = z
  .object({
    itemId: z.uuid().optional(),
    stage: z.enum(STAGES).optional(),
    /** The person's pick for this export; otherwise the project's, theirs, the company's, English. */
    language: languageInput.optional(),
    /** Export the latest approved version instead of the latest version. */
    approvedOnly: z.boolean().default(false),
  })
  .refine((v) => Boolean(v.itemId) !== Boolean(v.stage), { message: 'give itemId or stage, not both' });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_FIELDS = {
  id: true,
  scope: true,
  stage: true,
  itemId: true,
  approvedOnly: true,
  language: true,
  templateVersion: true,
  sources: true,
  fileName: true,
  sha256: true,
  createdById: true,
  createdAt: true,
} as const;

/**
 * Markdown export (Epic 4, F4.4): one item or a whole stage of a project
 * (US-415), in the language picked or inherited (US-416), written by a
 * versioned template whose version is kept with the export (US-417). The
 * file is stored with the export, so downloading it again gives the same
 * bytes.
 */
@Injectable()
export class ExportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly lists: ListsService,
  ) {}

  async create(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(raw);
    await this.assertMember(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { key: true, name: true, language: true } });
      const [me, settings] = await Promise.all([
        tx.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { displayName: true, preferredLanguage: true } }),
        tx.tenantSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { defaultLanguage: true } }),
      ]);
      const language: Language = input.language ?? project.language ?? me.preferredLanguage ?? settings?.defaultLanguage ?? 'en';

      let stage: Stage;
      let items: { id: string; code: string; title: string; ownerId: string }[];
      if (input.itemId) {
        const item = await tx.item.findFirst({
          where: { id: input.itemId, projectId },
          select: { id: true, code: true, title: true, ownerId: true, stage: true },
        });
        if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
        stage = item.stage as Stage;
        items = [item];
      } else {
        stage = input.stage!;
        items = await tx.item.findMany({
          where: { projectId, stage },
          select: { id: true, code: true, title: true, ownerId: true },
          orderBy: { code: 'asc' },
        });
      }

      const currentLists = await this.lists.read(tx);
      const exported: ExportItem[] = [];
      for (const item of items) {
        const version = await tx.itemVersion.findFirst({
          where: { itemId: item.id, ...(input.approvedOnly ? { status: 'approved' } : {}) },
          orderBy: { number: 'desc' },
        });
        if (!version) {
          if (input.itemId) throw new ConflictException({ code: 'NO_APPROVED_VERSION' });
          continue;
        }
        exported.push(await this.describe(tx, item, stage, version, currentLists));
      }

      const exportedAt = new Date();
      const doc: ExportInput = {
        scope: input.itemId ? 'item' : 'stage',
        stage,
        language,
        approvedOnly: input.approvedOnly,
        project: { key: project.key, name: project.name },
        exportedAt,
        exportedBy: me.displayName,
        items: exported,
      };
      const content = LATEST_TEMPLATE.render(doc, LATEST_TEMPLATE);
      const fileName = input.itemId
        ? `${exported[0]!.code}-v${exported[0]!.version.number}-${language}.md`
        : `${project.key}-${CODE_PREFIX[stage]}-${input.approvedOnly ? 'approved' : 'all'}-${language}-${exportedAt.toISOString().slice(0, 10)}.md`;
      const sources = exported.map((i, n) => ({
        itemId: items.find((it) => it.code === i.code)?.id ?? null,
        code: i.code,
        versionNumber: i.version.number,
        status: i.version.status,
        order: n,
      }));
      const row = await tx.export.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          scope: doc.scope,
          stage,
          itemId: input.itemId ?? null,
          approvedOnly: input.approvedOnly,
          language,
          templateVersion: LATEST_TEMPLATE.version,
          sources,
          fileName,
          content,
          sha256: createHash('sha256').update(content).digest('hex'),
          createdById: ctx.userId,
          createdAt: exportedAt,
        },
        select: LIST_FIELDS,
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'export.created',
        recordType: 'Export',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { projectId, scope: doc.scope, stage, itemId: input.itemId ?? null, language, templateVersion: row.templateVersion, items: sources.length },
      });
      return { ...row, createdByName: me.displayName, content };
    });
  }

  /** The project's exports, newest first, without their files. */
  async list(ctx: TenantContext, projectId: string, itemId?: string) {
    await this.assertMember(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.export.findMany({
        where: { projectId, ...(itemId ? { itemId } : {}) },
        select: LIST_FIELDS,
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      const names = await this.names(tx, rows.map((r) => r.createdById));
      return rows.map((r) => ({ ...r, createdByName: names.get(r.createdById) ?? null }));
    });
  }

  /** One export with its file, exactly as it was made. */
  async get(ctx: TenantContext, projectId: string, exportId: string) {
    await this.assertMember(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const row = await tx.export.findFirst({ where: { id: exportId, projectId }, select: { ...LIST_FIELDS, content: true } });
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND' });
      const names = await this.names(tx, [row.createdById]);
      return { ...row, createdByName: names.get(row.createdById) ?? null };
    });
  }

  /** Exporting reads items, so only project members export (not support, not admins off the project). */
  private async assertMember(ctx: TenantContext, projectId: string) {
    const facts = await this.permissions.assertProject(ctx, projectId, 'export');
    if (!facts.isProjectMember) throw new NotFoundException({ code: 'NOT_FOUND' });
  }

  /** One item version as an export or a hand-off package (US-520) prints it. */
  async describe(
    tx: Tx,
    item: { id: string; code: string; title: string; ownerId: string },
    stage: Stage,
    version: {
      number: number;
      status: string;
      contentLanguage: Language;
      formKey: string;
      formVersion: number;
      data: unknown;
      tags: string[];
      lists: unknown;
      contributorIds: string[];
      submittedAt: Date | null;
      decidedAt: Date | null;
    },
    currentLists: TenantLists,
  ): Promise<ExportItem> {
    const form = formVersion(version.formKey, version.formVersion);
    if (!form) throw new Error(`form ${version.formKey} v${version.formVersion} is not registered`);
    const data = (version.data ?? {}) as Record<string, unknown>;

    // Ids in the form data are people, items or files; look each kind up once.
    const ids = new Set<string>();
    collectIds(data, ids);
    const lastRound = await tx.review.aggregate({
      where: { itemId: item.id, versionNumber: version.number },
      _max: { round: true },
    });
    const approvals = lastRound._max.round
      ? await tx.review.findMany({
          where: { itemId: item.id, versionNumber: version.number, round: lastRound._max.round, kind: 'approver', status: 'approved' },
          select: { userId: true, decidedAt: true },
          orderBy: { decidedAt: 'asc' },
        })
      : [];
    const personIds = [...ids, item.ownerId, ...version.contributorIds, ...approvals.map((a) => a.userId)];
    const [people, linked, files] = await Promise.all([
      this.names(tx, personIds),
      tx.item.findMany({ where: { id: { in: [...ids] } }, select: { id: true, code: true, title: true } }),
      tx.itemFile.findMany({ where: { itemId: item.id }, select: { id: true, name: true } }),
    ]);
    return {
      code: item.code,
      title: item.title,
      stage,
      form,
      version: {
        number: version.number,
        status: version.status,
        contentLanguage: version.contentLanguage,
        data,
        tags: version.tags,
        lists: (version.lists as TenantLists | null) ?? currentLists,
        submittedAt: version.submittedAt,
        decidedAt: version.decidedAt,
      },
      ownerName: people.get(item.ownerId) ?? '',
      contributorNames: version.contributorIds.map((id) => people.get(id) ?? id),
      approvals: approvals.map((a) => ({ name: people.get(a.userId) ?? a.userId, decidedAt: a.decidedAt! })).filter((a) => a.decidedAt),
      people: Object.fromEntries(people),
      linked: Object.fromEntries(linked.map((l) => [l.id, { code: l.code, title: l.title }])),
      files: Object.fromEntries(files.map((f) => [f.id, f.name])),
    };
  }

  private async names(tx: Tx, ids: string[]) {
    const unique = [...new Set(ids)].filter((id) => UUID.test(id));
    if (!unique.length) return new Map<string, string>();
    const rows = await tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, displayName: true } });
    return new Map(rows.map((r) => [r.id, r.displayName]));
  }
}

function collectIds(v: unknown, into: Set<string>) {
  if (typeof v === 'string') {
    if (UUID.test(v)) into.add(v);
  } else if (Array.isArray(v)) {
    for (const x of v) collectIds(x, into);
  } else if (v && typeof v === 'object') {
    for (const x of Object.values(v)) collectIds(x, into);
  }
}

function parse(raw: unknown) {
  const result = exportInput.safeParse(raw ?? {});
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
