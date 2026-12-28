import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import type { Stage } from '../access/permissions.js';
import { PROJECT_ROLES } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ExportsService } from '../exports/exports.service.js';
import type { ExportItem, Language } from '../exports/model.js';
import { ListsService, type TenantLists } from '../forms/lists.service.js';
import { parentIds } from '../items/parents.js';
import { GitHubPublishService } from '../integrations/github/publish.service.js';
import { RecordsService } from '../records/records.service.js';
import { PACKAGE_VERSION, renderPackage, type PackageRecord } from './package.js';
import { languageInput } from '../i18n/languages.js';

/** Release 2 hand-off modes (decision Q6). Implement and review come later. */
export const HANDOFF_MODES = ['export', 'prepare'] as const;
export type HandoffMode = (typeof HANDOFF_MODES)[number];

const rolesInput = z.object({
  export: z.array(z.enum(PROJECT_ROLES)).max(PROJECT_ROLES.length),
  prepare: z.array(z.enum(PROJECT_ROLES)).max(PROJECT_ROLES.length),
});
export type HandoffRoles = z.infer<typeof rolesInput>;

export const DEFAULT_HANDOFF_ROLES: HandoffRoles = {
  export: ['tech_lead', 'solution_architect', 'developer', 'qa_engineer', 'product_owner', 'business_analyst'],
  prepare: ['tech_lead'],
};

const createInput = z.object({
  mode: z.enum(HANDOFF_MODES),
  /** The package's language; the item's own language when not given. */
  language: languageInput.optional(),
});

const LIST_FIELDS = {
  id: true,
  itemId: true,
  versionNumber: true,
  mode: true,
  language: true,
  packageVersion: true,
  sources: true,
  fileName: true,
  sha256: true,
  target: true,
  createdById: true,
  createdAt: true,
} as const;

/** How far up the parents the package context goes (Business request → Epic → Feature → story). */
const MAX_DEPTH = 4;

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  }
  return r.data;
};

export function readRoles(saved: unknown): HandoffRoles {
  const r = rolesInput.safeParse(saved);
  return r.success ? r.data : DEFAULT_HANDOFF_ROLES;
}

/**
 * Agent hand-off (Epic 5, F5.6): a Markdown package made from an approved
 * item (US-520), given out through modes that are separate rights (US-521).
 * Release 2 has export (download) and prepare (put the package on a new
 * branch, once the company's GitHub is connected). A person always starts
 * any agent; publishing, merging and deploying are never part of a mode.
 */
@Injectable()
export class HandoffService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly exports: ExportsService,
    private readonly lists: ListsService,
    private readonly records: RecordsService,
    private readonly gitHub: GitHubPublishService,
  ) {}

  async roles(ctx: TenantContext): Promise<HandoffRoles> {
    return this.db.withTenant(ctx, async (tx) => readRoles((await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { handoffRoles: true } })).handoffRoles));
  }

  /** US-521: a tenant admin picks the roles for each mode. */
  async setRoles(ctx: TenantContext, raw: unknown) {
    const input = parse(rolesInput, raw);
    const roles: HandoffRoles = { export: [...new Set(input.export)].sort(), prepare: [...new Set(input.prepare)].sort() };
    await this.db.withTenant(ctx, async (tx) => {
      const before = readRoles((await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { handoffRoles: true } })).handoffRoles);
      const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify(b);
      if (same(before.export, roles.export) && same(before.prepare, roles.prepare)) return;
      await tx.tenantSettings.update({ where: { tenantId: ctx.tenantId }, data: { handoffRoles: roles } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'tenant.handoff_roles_changed',
        recordType: 'TenantSettings',
        recordId: ctx.tenantId,
        correlationId: ctx.correlationId,
        details: { before, after: roles },
      });
    });
    return roles;
  }

  /** What this person may do with this item, and the packages already made. */
  async forItem(ctx: TenantContext, projectId: string, itemId: string) {
    const modes = await this.modes(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      await this.itemOf(tx, projectId, itemId);
      const approved = await tx.itemVersion.findFirst({ where: { itemId, status: 'approved' }, orderBy: { number: 'desc' }, select: { number: true } });
      const packages = await tx.agentHandoff.findMany({ where: { projectId, itemId }, orderBy: { createdAt: 'desc' }, take: 20, select: LIST_FIELDS });
      return {
        modes,
        approvedVersion: approved?.number ?? null,
        /** Prepare needs the project's home on GitHub (Epic 7). */
        prepareReady: await this.gitHub.handoffReady(tx, projectId),
        packages: await this.withNames(tx, packages),
      };
    });
  }

  /** US-520: make the package from the latest approved version. */
  async create(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(createInput, raw);
    const modes = await this.modes(ctx, projectId);
    if (!modes[input.mode]) throw new ForbiddenException({ code: 'HANDOFF_MODE_NOT_ALLOWED', mode: input.mode });
    // Records inherited from the parents, read with the person's own rights.
    const recordSets = await this.records.forItem(ctx, projectId, itemId);
    const built = await this.db.withTenant(ctx, async (tx) => {
      const item = await this.itemOf(tx, projectId, itemId);
      const version = await tx.itemVersion.findFirst({ where: { itemId, status: 'approved' }, orderBy: { number: 'desc' } });
      if (!version) throw new ConflictException({ code: 'NO_APPROVED_VERSION' });
      if (input.mode === 'prepare' && !(await this.gitHub.handoffReady(tx, projectId))) throw new ConflictException({ code: 'GITHUB_NOT_CONNECTED' });

      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { key: true, name: true } });
      const me = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { displayName: true } });
      const currentLists = await this.lists.read(tx);
      const described = await this.exports.describe(tx, item, item.stage, version, currentLists);
      const context = await this.context(tx, projectId, item, version.data, currentLists);
      const plans = item.stage === 'user_story' ? await this.plans(tx, projectId, itemId, currentLists) : undefined;
      const language: Language = input.language ?? version.contentLanguage;
      const createdAt = new Date();
      const records: PackageRecord[] = [
        ...recordSets.direct.map((r) => ({ ...r, via: null })),
        ...recordSets.inherited.map((r) => ({ ...r, via: r.via.map((v) => v.code).join(', ') })),
      ].map((r) => ({ code: r.code, kind: r.kind, title: r.title, status: r.status, description: r.description, mitigation: r.mitigation, via: r.via }));
      const content = renderPackage({ language, project, item: described, context: context.map((c) => c.described), records, plans: plans?.map((p) => p.described), createdAt, createdBy: me.displayName });
      const sources = [
        { itemId, code: item.code, versionNumber: version.number },
        ...context.map((c) => ({ itemId: c.id, code: c.described.code, versionNumber: c.described.version.number })),
        ...(plans ?? []).map((p) => ({ itemId: p.id, code: p.described.code, versionNumber: p.described.version.number })),
      ];
      return { item, version, language, sources, content, createdAt, me };
    });

    const { item, version, language, sources, content, createdAt, me } = built;
    const fileName = `${item.code}-v${version.number}-handoff-${language}.md`;
    // Prepare (decision Q6): the package on a new branch of the project's repository, outside the database transaction.
    const target =
      input.mode === 'prepare' ? await this.gitHub.prepareHandoff(ctx, projectId, { code: item.code, version: version.number, fileName, content }) : null;

    return this.db.withTenant(ctx, async (tx) => {
      const row = await tx.agentHandoff.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          itemId,
          versionNumber: version.number,
          mode: input.mode,
          language,
          packageVersion: PACKAGE_VERSION,
          sources,
          fileName,
          content,
          ...(target ? { target } : {}),
          sha256: createHash('sha256').update(content).digest('hex'),
          createdById: ctx.userId,
          createdAt,
        },
        select: LIST_FIELDS,
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'agent_handoff.created',
        recordType: 'AgentHandoff',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { projectId, itemId, code: item.code, versionNumber: version.number, mode: input.mode, language, sources: sources.length, target },
      });
      return { ...row, createdByName: me.displayName, content };
    });
  }

  /** One package with its file, to download again exactly as it was made. */
  async get(ctx: TenantContext, projectId: string, itemId: string, handoffId: string) {
    await this.modes(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const row = await tx.agentHandoff.findFirst({ where: { id: handoffId, projectId, itemId }, select: { ...LIST_FIELDS, content: true } });
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND' });
      return row;
    });
  }

  /** The modes this person may use on this project; a person off the project gets NOT_FOUND. */
  private async modes(ctx: TenantContext, projectId: string): Promise<Record<HandoffMode, boolean>> {
    const facts = await this.permissions.assertProject(ctx, projectId, 'view');
    if (!facts.isProjectMember || facts.supportAccess) throw new NotFoundException({ code: 'NOT_FOUND' });
    const roles = await this.roles(ctx);
    const has = (mode: HandoffMode) => facts.roles.some((r) => (roles[mode] as readonly string[]).includes(r));
    return { export: has('export'), prepare: has('prepare') };
  }

  private async itemOf(tx: Tx, projectId: string, itemId: string) {
    const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, code: true, title: true, ownerId: true, stage: true } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
    return { ...item, stage: item.stage as Stage };
  }

  /**
   * The approved parents, nearest first, and for a story the approved
   * functional specs of its Feature (they hold the requirements and data
   * items the story's choices point to).
   */
  private async context(tx: Tx, projectId: string, item: { id: string; stage: Stage }, data: unknown, currentLists: TenantLists) {
    const found: { id: string; described: ExportItem }[] = [];
    const seen = new Set([item.id]);
    let frontier = parentIds(item.stage, data);
    for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
      const next: string[] = [];
      for (const id of frontier) {
        if (seen.has(id)) continue;
        seen.add(id);
        const approved = await this.approved(tx, projectId, id, currentLists);
        if (!approved) continue;
        found.push(approved);
        next.push(...parentIds(approved.described.stage, approved.described.version.data));
      }
      frontier = next;
    }
    if (item.stage === 'user_story') {
      const featureIds = new Set(parentIds('user_story', data));
      const specs = await tx.item.findMany({ where: { projectId, stage: 'functional_spec' }, select: { id: true }, orderBy: { code: 'asc' } });
      for (const s of specs) {
        if (seen.has(s.id)) continue;
        const approved = await this.approved(tx, projectId, s.id, currentLists);
        if (approved && parentIds('functional_spec', approved.described.version.data).some((f) => featureIds.has(f))) found.push(approved);
      }
    }
    return found;
  }

  /** US-1108: the story's approved development plans, oldest code first. */
  private async plans(tx: Tx, projectId: string, storyId: string, currentLists: TenantLists) {
    const items = await tx.item.findMany({ where: { projectId, stage: 'development_preparation' }, select: { id: true }, orderBy: { code: 'asc' } });
    const found: { id: string; described: ExportItem }[] = [];
    for (const i of items) {
      const approved = await this.approved(tx, projectId, i.id, currentLists);
      if (approved && approved.described.version.data.story === storyId) found.push(approved);
    }
    return found;
  }

  private async approved(tx: Tx, projectId: string, itemId: string, currentLists: TenantLists) {
    const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, code: true, title: true, ownerId: true, stage: true } });
    if (!item) return null;
    const version = await tx.itemVersion.findFirst({ where: { itemId, status: 'approved' }, orderBy: { number: 'desc' } });
    if (!version) return null;
    return { id: item.id, described: await this.exports.describe(tx, item, item.stage as Stage, version, currentLists) };
  }

  private async withNames<T extends { createdById: string }>(tx: Tx, rows: T[]) {
    const ids = [...new Set(rows.map((r) => r.createdById))];
    const people = ids.length ? await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } }) : [];
    const names = new Map(people.map((p) => [p.id, p.displayName]));
    return rows.map((r) => ({ ...r, createdByName: names.get(r.createdById) ?? null }));
  }
}
