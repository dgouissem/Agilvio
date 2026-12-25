import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { TOOL_JOBS } from '../sync/handlers.js';
import { ToolConnectors } from './connectors.js';
import { PROJECT_TOOLS, type ProjectTool } from './tools.js';

const chooseInput = z.object({
  /** null: approved items are not sent anywhere. */
  tool: z.enum(PROJECT_TOOLS).nullable(),
  /** The person has seen that tickets stay behind in the old tool. */
  confirmed: z.boolean().optional(),
});

export type ToolState = 'connected' | 'needs_attention' | 'not_connected';

/** Failures that mean the connection itself has a problem, not one item. */
const CONNECTION_PROBLEM = [{ errorCode: 'SECRET_MISSING' }, { errorCode: { endsWith: '_SIGN_IN_FAILED' } }, { errorCode: { endsWith: '_APPROVAL_NEEDED' } }, { errorCode: { endsWith: '_NO_ACCESS' } }];

/** Tools the platform signs in to with its own key, so the company has none stored. */
const NO_SECRET: ProjectTool[] = ['github_issues'];

/** Shown on the sync page in the person's language. */
export const TOOL_CHANGED_NOTE = 'TOOL_CHANGED';

/** F18.1: the company's project tools (US-1801) and the one each project sends to (US-1802). */
@Injectable()
export class ProjectToolsService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
  ) {}

  /** US-1801: every tool with its state, for Company settings. */
  async forCompany(ctx: TenantContext) {
    return { tools: await this.db.withTenant(ctx, (tx) => this.states(tx)) };
  }

  /** US-1802: the project's tool, what it can choose, and the tickets it has in each tool. */
  async forProject(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const project = await tx.project.findFirst({ where: { id: projectId }, select: { projectTool: true } });
      if (!project) throw new NotFoundException({ code: 'NOT_FOUND' });
      const [tools, mappings] = await Promise.all([this.states(tx), tx.toolMapping.findMany({ where: { projectId }, select: { system: true } })]);
      const rows = [];
      for (const t of tools) {
        rows.push({ ...t, mapped: mappings.some((m) => m.system === t.tool), tickets: await this.tickets(tx, projectId, t.tool) });
      }
      return { tool: project.projectTool as ProjectTool | null, tools: rows };
    });
  }

  async choose(ctx: TenantContext, projectId: string, raw: unknown) {
    const r = chooseInput.safeParse(raw);
    if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
    const { tool, confirmed } = r.data;
    await this.permissions.assertProject(ctx, projectId, 'administer');
    await this.db.withTenant(ctx, async (tx) => {
      // One change at a time, so the confirmation is about the tool that is really replaced.
      const [row] = await tx.$queryRaw<{ project_tool: ProjectTool | null }[]>`SELECT project_tool FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND' });
      const before = row.project_tool;
      if (before === tool) return;
      if (tool) {
        const wanted = (await this.states(tx)).find((t) => t.tool === tool)!;
        if (!wanted.available) throw new ConflictException({ code: 'TOOL_NOT_AVAILABLE' });
        if (wanted.state === 'not_connected') throw new ConflictException({ code: 'TOOL_NOT_CONNECTED' });
      }
      const tickets = before ? await this.tickets(tx, projectId, before) : 0;
      if (tickets && !confirmed) throw new ConflictException({ code: 'CONFIRM_TOOL_CHANGE', tool: before, tickets });

      await tx.project.update({ where: { id: projectId }, data: { projectTool: tool } });
      // What still waited for the old tool will not go there any more. The history stays.
      const stopped = before
        ? await tx.syncJob.updateMany({
            where: { projectId, kind: { in: [...TOOL_JOBS] }, status: { in: ['queued', 'failed'] } },
            data: { status: 'resolved', resolvedById: ctx.userId, resolutionNote: TOOL_CHANGED_NOTE, finishedAt: new Date() },
          })
        : { count: 0 };
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.tool_chosen',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { from: before, to: tool, ticketsLeft: tickets, stoppedJobs: stopped.count },
      });
    });
    return this.forProject(ctx, projectId);
  }

  private async states(tx: Tx) {
    const [connections, problems] = await Promise.all([
      tx.integrationConnection.findMany({ select: { kind: true, status: true, secretRef: true, lastTestOk: true, lastTestedAt: true } }),
      tx.syncJob.groupBy({ by: ['tool'], where: { status: 'failed', tool: { not: null }, OR: CONNECTION_PROBLEM }, _max: { finishedAt: true } }),
    ]);
    return PROJECT_TOOLS.map((tool) => {
      const available = this.connectors.has(tool);
      const lastProblem = problems.find((p) => p.tool === tool)?._max.finishedAt;
      const c = available ? connections.find((x) => x.kind === tool && x.status === 'active') : undefined;
      // A failed send counts until a later test succeeds.
      const failedSince = Boolean(c && lastProblem && !(c.lastTestOk && c.lastTestedAt && c.lastTestedAt > lastProblem));
      const state: ToolState = !c ? 'not_connected' : (!c.secretRef && !NO_SECRET.includes(tool)) || c.lastTestOk === false || failedSince ? 'needs_attention' : 'connected';
      return { tool, available, sends: this.connectors.sends(tool), state };
    });
  }

  /** Items, tasks and defects that have a ticket in the tool. */
  private async tickets(tx: Tx, projectId: string, system: ProjectTool) {
    const where = { projectId, system };
    const counts = [await tx.externalReference.count({ where }), await tx.toolTask.count({ where }), await tx.toolDefect.count({ where })];
    return counts.reduce((a, b) => a + b, 0);
  }
}
