import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { answerFailure, type ToolConnector } from './connector.js';
import { ToolConnectors } from './connectors.js';
import {
  checkMapping,
  FIELD_OWNERSHIP,
  MAPPED_FIELDS,
  PRIORITIES,
  SYNCED_STAGES,
  typeNamed,
  type MappingDraft,
  type PriorityMapping,
  type ProjectTypes,
  type SyncedStage,
  type ToolProjectDetails,
} from './mapping.js';
import { projectTool, PROJECT_TOOLS, type ProjectTool } from './tools.js';

const toolInput = z.enum(PROJECT_TOOLS).optional();
const name = z.string().trim().min(1).max(200);
const fieldRef = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/).nullable();
const typesInput = z.object(
  Object.fromEntries(SYNCED_STAGES.map((s) => [s, z.object({ type: name.nullable(), fields: z.object(Object.fromEntries(MAPPED_FIELDS.map((f) => [f, fieldRef])) as Record<string, typeof fieldRef>) })])) as Record<
    string,
    z.ZodTypeAny
  >,
);
const mappingInput = z.object({
  /** Left out: the project's tool, or the company's connected one while the project has none. */
  tool: toolInput,
  externalProjectId: name,
  area: z.string().trim().min(1).max(4000).nullable().optional(),
  /** US-2002: a board of the tool, where it has them; null: none. */
  board: z.string().trim().min(1).max(200).nullable().optional(),
  /** Each left out: what the tool's connector suggests. Types are required where the suggestion is only a start. */
  types: typesInput.optional(),
  priorities: z.object(Object.fromEntries(PRIORITIES.map((p) => [p, z.string().trim().max(200)])) as Record<string, z.ZodString>).optional(),
  /** US-1105 and US-1505: the ticket type tasks and QA defects become; null: not sent. */
  taskType: name.nullable().optional(),
  bugType: name.nullable().optional(),
});

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  return r.data;
};

/** US-1804: where a project's items land in its tool, on one page for every tool (project admin). */
@Injectable()
export class ToolMappingService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
  ) {}

  async mapping(ctx: TenantContext, projectId: string, asked?: unknown) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const tool = await this.toolFor(tx, projectId, parse(toolInput, asked));
      const [connection, mapping] = tool
        ? await Promise.all([
            tx.integrationConnection.findFirst({ where: { kind: tool } }),
            tx.toolMapping.findUnique({ where: { tenantId_projectId_system: { tenantId: ctx.tenantId, projectId, system: tool } } }),
          ])
        : [null, null];
      return {
        tool,
        connected: connection?.status === 'active',
        site: tool && connection && this.connectors.has(tool) ? this.connectors.get(tool).site(connection.settings) : null,
        mapping: mapping && {
          externalProjectId: mapping.externalProjectId,
          externalProjectName: mapping.externalProjectName,
          area: mapping.area,
          board: mapping.board,
          boardName: mapping.boardName,
          process: mapping.process,
          processName: mapping.processName,
          types: mapping.types as unknown as ProjectTypes,
          priorities: mapping.priorities as unknown as PriorityMapping | null,
          taskType: mapping.taskType,
          bugType: mapping.bugType,
          updatedAt: mapping.updatedAt,
        },
        ownership: FIELD_OWNERSHIP,
      };
    });
  }

  /** The company's projects in the tool, to pick from. */
  async toolProjects(ctx: TenantContext, projectId: string, asked?: unknown) {
    const connector = await this.connector(ctx, projectId, parse(toolInput, asked));
    return connector.projects(ctx).catch((e: unknown) => answerFailure(connector, e));
  }

  /** What one of the tool's projects offers, with a suggested mapping and its problems. */
  async toolProject(ctx: TenantContext, projectId: string, toolProjectId: string, asked?: unknown) {
    const connector = await this.connector(ctx, projectId, parse(toolInput, asked));
    const details = await this.describe(ctx, connector, toolProjectId);
    return { ...details, check: checkMapping(this.draft({}, details), details) };
  }

  /** The problems of a mapping before it is saved. */
  async check(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(mappingInput, raw);
    const connector = await this.connector(ctx, projectId, input.tool);
    const details = await this.describe(ctx, connector, input.externalProjectId);
    return checkMapping(this.draft(input, details), details);
  }

  async save(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(mappingInput, raw);
    const connector = await this.connector(ctx, projectId, input.tool);
    const { tool } = connector;
    const details = await this.describe(ctx, connector, input.externalProjectId);
    if (!details.readyMade && !input.types) throw new BadRequestException({ code: 'MAPPING_REQUIRED' });
    const draft = this.draft(input, details);
    const check = checkMapping(draft, details);
    if (check.errors.length) throw new BadRequestException({ code: 'MAPPING_INVALID', ...check });
    // The tool's own spelling.
    const exact = (type: string | null) => type && typeNamed(details.ticketTypes, type)!.name;
    const area = details.areas.find((a) => a.toLowerCase() === draft.area?.toLowerCase()) ?? null;

    await this.db.withTenant(ctx, async (tx) => {
      // US-1802: one tool per project. The first mapping makes this the project's tool.
      const [{ project_tool: current }] = await tx.$queryRaw<[{ project_tool: string | null }]>`SELECT project_tool FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      if (current && current !== tool) throw new ConflictException({ code: 'OTHER_TOOL_CHOSEN', tool: current });
      const connection = await tx.integrationConnection.findFirst({ where: { kind: tool, status: 'active' }, select: { id: true } });
      if (!connection) throw new ConflictException({ code: 'NOT_CONNECTED' });
      if (!current) {
        await tx.project.update({ where: { id: projectId }, data: { projectTool: tool } });
        await this.audit.record(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: 'project.tool_chosen', recordType: 'Project', recordId: projectId, correlationId: ctx.correlationId, details: { from: null, to: tool } });
      }
      const data = {
        connectionId: connection.id,
        externalProjectId: details.project.id,
        externalProjectName: details.project.name,
        area,
        board: draft.board ?? null,
        boardName: details.boards?.find((b) => b.id === draft.board)?.name ?? null,
        process: details.process,
        processName: details.processName,
        types: draft.types as object,
        priorities: draft.priorities as object,
        taskType: exact(draft.taskType),
        bugType: exact(draft.bugType),
        updatedById: ctx.userId,
      };
      const saved = await tx.toolMapping.upsert({
        where: { tenantId_projectId_system: { tenantId: ctx.tenantId, projectId, system: tool } },
        create: { ...data, tenantId: ctx.tenantId, projectId, system: tool, createdById: ctx.userId },
        update: data,
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.tool_mapped',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: {
          tool,
          mappingId: saved.id,
          toolProject: details.project.name,
          area,
          ...(details.boards !== undefined ? { board: data.boardName } : {}),
          process: details.process,
          types: Object.fromEntries(SYNCED_STAGES.map((s) => [s, draft.types[s].type])),
          priorities: draft.priorities,
          taskType: data.taskType,
          bugType: data.bugType,
          warnings: check.warnings.length,
        },
      });
    });
    return { ...(await this.mapping(ctx, projectId)), warnings: check.warnings };
  }

  async remove(ctx: TenantContext, projectId: string, asked?: unknown) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    await this.db.withTenant(ctx, async (tx) => {
      const tool = await this.toolFor(tx, projectId, parse(toolInput, asked));
      const existing = tool && (await tx.toolMapping.findUnique({ where: { tenantId_projectId_system: { tenantId: ctx.tenantId, projectId, system: tool } } }));
      if (!existing) throw new NotFoundException({ code: 'NOT_FOUND' });
      await tx.toolMapping.delete({ where: { id: existing.id } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.tool_unmapped',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { tool, toolProject: existing.externalProjectName, area: existing.area },
      });
    });
  }

  private draft(input: Partial<z.infer<typeof mappingInput>>, details: ToolProjectDetails): MappingDraft {
    return {
      area: input.area ?? details.areas[0] ?? null,
      board: input.board ?? null,
      types: this.types(input.types as ProjectTypes | undefined, details),
      priorities: (input.priorities as PriorityMapping | undefined) ?? details.suggestedPriorities,
      taskType: input.taskType === undefined ? details.suggestedTaskType : input.taskType,
      bugType: input.bugType === undefined ? details.suggestedBugType : input.bugType,
    };
  }

  /** What was picked, with the fields that are no choice in this tool as suggested. */
  private types(picked: ProjectTypes | undefined, details: ToolProjectDetails): ProjectTypes {
    if (!picked) return details.suggested;
    const fixed = (stage: SyncedStage) => Object.fromEntries((details.fixedFields ?? []).map((f) => [f, details.suggested[stage].fields[f]]));
    return Object.fromEntries(SYNCED_STAGES.map((s) => [s, { ...picked[s], fields: { ...picked[s].fields, ...fixed(s) } }])) as ProjectTypes;
  }

  private describe(ctx: TenantContext, connector: ToolConnector, toolProjectId: string) {
    return connector.describe(ctx, toolProjectId).catch((e: unknown) => answerFailure(connector, e));
  }

  private async connector(ctx: TenantContext, projectId: string, asked?: ProjectTool) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    const tool = await this.db.withTenant(ctx, (tx) => this.toolFor(tx, projectId, asked));
    if (!tool) throw new ConflictException({ code: 'NOT_CONNECTED' });
    if (!this.connectors.has(tool)) throw new ConflictException({ code: 'TOOL_NOT_AVAILABLE' });
    return this.connectors.get(tool);
  }

  /** The project's tool; while it has none, the company's first connected one. */
  private async toolFor(tx: Tx, projectId: string, asked?: ProjectTool): Promise<ProjectTool | null> {
    if (asked) return asked;
    const chosen = await projectTool(tx, projectId);
    if (chosen) return chosen;
    const connected = await tx.integrationConnection.findMany({ where: { status: 'active' }, select: { kind: true } });
    return PROJECT_TOOLS.find((t) => this.connectors.has(t) && connected.some((c) => c.kind === t)) ?? null;
  }
}
