import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { STAGES, allowedActions } from '../access/permissions.js';
import { PermissionService } from '../access/permission.service.js';
import { PROJECT_ROLES } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { latestForm } from '../forms/registry.js';
import { languageInput } from '../i18n/languages.js';

export const createProjectInput = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/, 'two to ten capital letters or digits, starting with a letter'),
  name: z.string().trim().min(1).max(200),
  projectAdminUserId: z.uuid(),
});

export const setMemberInput = z.object({
  roles: z.array(z.enum(PROJECT_ROLES)).max(PROJECT_ROLES.length).transform((r) => [...new Set(r)].sort()),
  projectAdmin: z.boolean().default(false),
});

/** US-416: the language this project's documents are exported in; null follows each person. */
export const projectSettingsInput = z.object({ language: languageInput.nullable() });

const PROJECT_FIELDS = { id: true, key: true, name: true, language: true, aiEnabled: true, createdAt: true } as const;

@Injectable()
export class ProjectsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
  ) {}

  /** Members see their projects; tenant admins and support see every project (US-108). */
  list(ctx: TenantContext) {
    const seesAll = ctx.tenantAdmin || Boolean(ctx.supportGrantId);
    return this.db.withTenant(ctx, async (tx) => {
      const projects = await tx.project.findMany({
        where: seesAll ? {} : { members: { some: { userId: ctx.userId } } },
        select: { ...PROJECT_FIELDS, members: { where: { userId: ctx.userId }, select: { roles: true, projectAdmin: true } } },
        orderBy: { name: 'asc' },
        take: 200,
      });
      return projects.map(({ members, ...p }) => ({
        ...p,
        myRoles: members[0]?.roles ?? [],
        iAmProjectAdmin: members[0]?.projectAdmin ?? false,
      }));
    });
  }

  async create(ctx: TenantContext, raw: unknown) {
    const input = parse(createProjectInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const admin = await tx.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: input.projectAdminUserId } },
      });
      if (!admin || admin.status !== 'active') throw new BadRequestException({ code: 'PROJECT_ADMIN_NOT_IN_COMPANY' });

      const exists = await tx.project.findUnique({ where: { tenantId_key: { tenantId: ctx.tenantId, key: input.key } } });
      if (exists) throw new ConflictException({ code: 'PROJECT_KEY_TAKEN' });

      const project = await tx.project.create({
        data: { tenantId: ctx.tenantId, key: input.key, name: input.name },
        select: PROJECT_FIELDS,
      });
      await tx.projectMembership.create({
        data: { tenantId: ctx.tenantId, projectId: project.id, userId: input.projectAdminUserId, roles: [], projectAdmin: true },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.created',
        recordType: 'Project',
        recordId: project.id,
        correlationId: ctx.correlationId,
        details: { key: input.key, projectAdminUserId: input.projectAdminUserId },
      });
      return project;
    });
  }

  async get(ctx: TenantContext, projectId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const project = await tx.project.findUnique({ where: { id: projectId }, select: PROJECT_FIELDS });
      if (!project) throw new NotFoundException({ code: 'NOT_FOUND' });
      const facts = await this.permissions.facts(tx, ctx, projectId);
      const permissions = allowedActions(facts!);
      // A stage whose form is not built yet can't be started (its rules and writers come first).
      for (const stage of STAGES) {
        if (!latestForm(stage)) permissions.stages[stage] = permissions.stages[stage].filter((a) => a !== 'create');
      }
      return { ...project, permissions };
    });
  }

  async setSettings(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(projectSettingsInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const before = await tx.project.findUnique({ where: { id: projectId }, select: { language: true } });
      if (!before) throw new NotFoundException({ code: 'NOT_FOUND' });
      const project = await tx.project.update({ where: { id: projectId }, data: { language: input.language }, select: PROJECT_FIELDS });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.settings.changed',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { languageBefore: before.language, languageAfter: input.language },
      });
      return project;
    });
  }

  members(ctx: TenantContext, projectId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.projectMembership.findMany({
        where: { projectId },
        select: {
          roles: true,
          projectAdmin: true,
          membership: { select: { user: { select: { id: true, email: true, displayName: true } } } },
        },
        orderBy: { membership: { user: { displayName: 'asc' } } },
      });
      return rows.map((r) => ({ ...r.membership.user, roles: r.roles, projectAdmin: r.projectAdmin }));
    });
  }

  /** Adds a person to the project or changes their roles (US-109). */
  async setMember(ctx: TenantContext, projectId: string, userId: string, raw: unknown) {
    const input = parse(setMemberInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const inCompany = await tx.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
      });
      if (!inCompany || inCompany.status !== 'active') throw new BadRequestException({ code: 'NOT_IN_COMPANY' });

      const before = await tx.projectMembership.findUnique({
        where: { tenantId_projectId_userId: { tenantId: ctx.tenantId, projectId, userId } },
      });
      if (before?.projectAdmin && !input.projectAdmin) await this.keepOneAdmin(tx, projectId, userId);

      const after = await tx.projectMembership.upsert({
        where: { tenantId_projectId_userId: { tenantId: ctx.tenantId, projectId, userId } },
        update: { roles: input.roles, projectAdmin: input.projectAdmin },
        create: { tenantId: ctx.tenantId, projectId, userId, roles: input.roles, projectAdmin: input.projectAdmin },
        select: { roles: true, projectAdmin: true },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: before ? 'project.member.changed' : 'project.member.added',
        recordType: 'ProjectMembership',
        recordId: `${projectId}:${userId}`,
        correlationId: ctx.correlationId,
        details: {
          userId,
          rolesBefore: before?.roles ?? [],
          rolesAfter: after.roles,
          projectAdminBefore: before?.projectAdmin ?? false,
          projectAdminAfter: after.projectAdmin,
        },
      });
      return { userId, ...after };
    });
  }

  async removeMember(ctx: TenantContext, projectId: string, userId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const before = await tx.projectMembership.findUnique({
        where: { tenantId_projectId_userId: { tenantId: ctx.tenantId, projectId, userId } },
      });
      if (!before) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (before.projectAdmin) await this.keepOneAdmin(tx, projectId, userId);
      await tx.projectMembership.delete({ where: { id: before.id } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.member.removed',
        recordType: 'ProjectMembership',
        recordId: `${projectId}:${userId}`,
        correlationId: ctx.correlationId,
        details: { userId, rolesBefore: before.roles, projectAdminBefore: before.projectAdmin },
      });
    });
  }

  private async keepOneAdmin(tx: Parameters<Parameters<TenantDb['withTenant']>[1]>[0], projectId: string, leavingUserId: string) {
    const others = await tx.projectMembership.count({
      where: { projectId, projectAdmin: true, userId: { not: leavingUserId } },
    });
    if (others === 0) throw new ConflictException({ code: 'LAST_PROJECT_ADMIN' });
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
