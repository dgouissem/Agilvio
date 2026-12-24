import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { ADO_CLIENT, SECRET_STORE } from '../../tokens.js';
import { secretName, type SecretStore } from '../secrets/secret-store.js';
import { AdoError, type AdoClient, type AdoTarget } from './ado-client.js';
import {
  FIELD_OWNERSHIP,
  MAPPED_FIELDS,
  SYNCED_STAGES,
  SYSTEM_PROCESSES,
  checkMapping,
  defaultTypes,
  type ProcessKind,
  type ProjectTypes,
} from './model.js';

const KIND = 'azure_devops';

/** Azure DevOps Services organisation URLs only: never any other host (no request to arbitrary servers). */
const ORG_URL = /^https:\/\/(?:dev\.azure\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,49})|([A-Za-z0-9][A-Za-z0-9-]{0,49})\.visualstudio\.com)\/?$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const connectInput = z
  .object({
    organizationUrl: z.string().trim().max(200),
    authMethod: z.enum(['service_principal', 'pat']),
    entraTenantId: z.string().trim().regex(GUID).optional(),
    clientId: z.string().trim().regex(GUID).optional(),
    /** Left out: keep the secret already stored. */
    secret: z.string().trim().min(8).max(2000).optional(),
  })
  .refine((v) => v.authMethod === 'pat' || (v.entraTenantId && v.clientId), { message: 'entraTenantId and clientId are needed', path: ['clientId'] });

const fieldRef = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_.]{0,127}$/).nullable();
const typesInput = z.object(
  Object.fromEntries(
    SYNCED_STAGES.map((s) => [
      s,
      z.object({ type: z.string().trim().min(1).max(128), fields: z.object(Object.fromEntries(MAPPED_FIELDS.map((f) => [f, fieldRef])) as Record<string, typeof fieldRef>) }),
    ]),
  ) as Record<string, z.ZodTypeAny>,
);

const mappingInput = z.object({
  adoProjectId: z.string().trim().regex(GUID),
  areaPath: z.string().trim().min(1).max(4000),
  /** Required for a customised process; otherwise the Agile or Scrum mapping is used unless given. */
  types: typesInput.optional(),
  /** US-1105: the work item type development plan tasks become; null: not sent. Left out: Task when the project has it. */
  taskType: z.string().trim().min(1).max(128).nullable().optional(),
  bugType: z.string().trim().min(1).max(128).nullable().optional(),
});

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  }
  return r.data;
};

interface AdoSettings {
  organizationUrl: string;
  authMethod: 'service_principal' | 'pat';
  entraTenantId?: string;
  clientId?: string;
}

/** Turns an Azure DevOps failure into an answer the screen can explain. */
export function adoFailure(e: unknown): never {
  if (e instanceof AdoError) throw new BadGatewayException({ code: e.code, message: e.message });
  throw e;
}

export function processKind(typeId: string, parentTypeId: string | null): ProcessKind {
  const base = SYSTEM_PROCESSES[(parentTypeId ?? typeId).toLowerCase()];
  return base === 'agile' || base === 'scrum' ? base : 'custom';
}

/**
 * Azure DevOps connection and mapping (Epic 6, F6.1): the company's
 * organisation (US-601), where each project's items land (US-602) and the
 * field-ownership table (US-603). Sending and reading back come with F6.2
 * to F6.4, which use `target` and the saved mapping.
 */
@Injectable()
export class AzureDevOpsService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    @Inject(SECRET_STORE) private readonly secrets: SecretStore,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
  ) {}

  // ----- US-601: the company's connection (tenant admin) -----

  async connection(ctx: TenantContext) {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    return { connection: row ? this.present(row) : null };
  }

  async connect(ctx: TenantContext, raw: unknown) {
    const input = parse(connectInput, raw);
    const m = ORG_URL.exec(input.organizationUrl);
    if (!m) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'organizationUrl', code: 'ADO_URL' }] });
    const organizationUrl = `https://dev.azure.com/${m[1] ?? m[2]}`;
    const settings: AdoSettings =
      input.authMethod === 'pat'
        ? { organizationUrl, authMethod: 'pat' }
        : { organizationUrl, authMethod: 'service_principal', entraTenantId: input.entraTenantId!.toLowerCase(), clientId: input.clientId!.toLowerCase() };

    const existing = await this.db.withTenant(ctx, (tx) => this.row(tx));
    const before = existing ? (existing.settings as unknown as AdoSettings) : null;
    const hasSecret = Boolean(existing?.secretRef && existing.status === 'active');
    // A new sign-in method or a new organisation always needs its own secret.
    const sameTarget = before && before.authMethod === settings.authMethod && before.organizationUrl === organizationUrl && before.clientId === settings.clientId;
    if (!input.secret && !(hasSecret && sameTarget)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'secret', code: 'REQUIRED' }] });
    }
    const name = secretName(ctx.tenantId, 'azure-devops');
    if (input.secret) await this.secrets.put(name, input.secret);

    const row = await this.db.withTenant(ctx, async (tx) => {
      const data = {
        status: 'active',
        settings: settings as object,
        secretRef: name,
        updatedById: ctx.userId,
        // A changed connection has to be tested again.
        ...(input.secret || !sameTarget ? { lastTestedAt: null, lastTestOk: null, lastTestMessage: null } : {}),
      };
      const saved = existing
        ? await tx.integrationConnection.update({ where: { id: existing.id }, data })
        : await tx.integrationConnection.create({ data: { ...data, tenantId: ctx.tenantId, kind: KIND, createdById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: existing ? 'integration.updated' : 'integration.connected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        // Never the secret itself.
        details: { kind: KIND, organizationUrl, authMethod: settings.authMethod, clientId: settings.clientId ?? null, secretChanged: Boolean(input.secret), before: before ? { ...before } : null },
      });
      return saved;
    });
    return this.present(row);
  }

  /** US-601 connection test: signs in and lists the organisation's projects. */
  async test(ctx: TenantContext) {
    const { row, target } = await this.target(ctx);
    let ok = true;
    let code: string | null = null;
    let message: string;
    let projects = 0;
    try {
      projects = (await this.ado.listProjects(target)).length;
      message = `${projects} project(s) visible`;
    } catch (e) {
      if (!(e instanceof AdoError)) throw e;
      ok = false;
      code = e.code;
      message = e.message;
    }
    await this.db.withTenant(ctx, async (tx) => {
      await tx.integrationConnection.update({ where: { id: row.id }, data: { lastTestedAt: new Date(), lastTestOk: ok, lastTestMessage: message.slice(0, 500) } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.tested',
        recordType: 'IntegrationConnection',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, ok, code, projects },
      });
    });
    return { ok, code, message, projects };
  }

  /** Switches the connection off and removes its secret; project mappings are kept for a later reconnect. */
  async disconnect(ctx: TenantContext) {
    const existing = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!existing || existing.status !== 'active') throw new NotFoundException({ code: 'NOT_CONNECTED' });
    if (existing.secretRef) await this.secrets.remove(existing.secretRef);
    const row = await this.db.withTenant(ctx, async (tx) => {
      const saved = await tx.integrationConnection.update({ where: { id: existing.id }, data: { status: 'disconnected', secretRef: null, updatedById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.disconnected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, organizationUrl: (existing.settings as unknown as AdoSettings).organizationUrl },
      });
      return saved;
    });
    return this.present(row);
  }

  /**
   * How to reach the company's organisation, for this Feature and the sync
   * Features after it. Only ever this company's own connection and secret.
   */
  async target(ctx: TenantContext): Promise<{ row: { id: string }; target: AdoTarget }> {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!row || row.status !== 'active' || !row.secretRef) throw new ConflictException({ code: 'NOT_CONNECTED' });
    const secret = await this.secrets.get(row.secretRef);
    if (!secret) throw new ConflictException({ code: 'SECRET_MISSING' });
    const s = row.settings as unknown as AdoSettings;
    const target: AdoTarget =
      s.authMethod === 'pat'
        ? { organizationUrl: s.organizationUrl, auth: { method: 'pat', secret } }
        : { organizationUrl: s.organizationUrl, auth: { method: 'service_principal', entraTenantId: s.entraTenantId!, clientId: s.clientId!, secret } };
    return { row, target };
  }

  // ----- US-602 / US-603: a project's mapping (project admin) -----

  async mapping(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const [connection, mapping] = await Promise.all([this.row(tx), tx.toolMapping.findUnique({ where: { tenantId_projectId_system: { tenantId: ctx.tenantId, projectId, system: KIND } } })]);
      return {
        connected: connection?.status === 'active',
        organizationUrl: connection ? (connection.settings as unknown as AdoSettings).organizationUrl : null,
        mapping: mapping && {
          adoProjectId: mapping.adoProjectId,
          adoProjectName: mapping.adoProjectName,
          areaPath: mapping.areaPath,
          process: mapping.process as ProcessKind,
          processName: mapping.processName,
          types: mapping.types as unknown as ProjectTypes,
          taskType: mapping.taskType,
          bugType: mapping.bugType,
          updatedAt: mapping.updatedAt,
        },
        ownership: FIELD_OWNERSHIP,
      };
    });
  }

  /** The organisation's projects, to pick from. */
  async adoProjects(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    const { target } = await this.target(ctx);
    return this.ado.listProjects(target).catch(adoFailure);
  }

  /** What one Azure DevOps project offers: its process, areas and work item types, with a suggested mapping. */
  async adoProjectDetails(ctx: TenantContext, projectId: string, adoProjectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    if (!GUID.test(adoProjectId)) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'adoProjectId', code: 'invalid_format' }] });
    const { target } = await this.target(ctx);
    return this.details(target, adoProjectId).catch(adoFailure);
  }

  async saveMapping(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(mappingInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    const { row: connection, target } = await this.target(ctx);
    const details = await this.details(target, input.adoProjectId).catch(adoFailure);
    if (!details.areaPaths.some((a) => a.toLowerCase() === input.areaPath.toLowerCase())) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'areaPath', code: 'ADO_AREA_NOT_FOUND' }] });
    }
    const areaPath = details.areaPaths.find((a) => a.toLowerCase() === input.areaPath.toLowerCase())!;
    if (details.process === 'custom' && !input.types) throw new BadRequestException({ code: 'MAPPING_REQUIRED' });
    const types = (input.types as ProjectTypes | undefined) ?? details.suggested;
    const check = checkMapping(types, details.workItemTypes, false);
    const taskType = input.taskType === undefined ? details.suggestedTaskType : input.taskType && details.workItemTypes.find((t) => t.name.toLowerCase() === input.taskType!.toLowerCase())?.name;
    if (input.taskType && !taskType) check.errors.push({ stage: 'task', field: null, code: 'TYPE_NOT_FOUND' });
    // US-1505: the type QA defects become.
    const bugType = input.bugType === undefined ? details.suggestedBugType : input.bugType && details.workItemTypes.find((t) => t.name.toLowerCase() === input.bugType!.toLowerCase())?.name;
    if (input.bugType && !bugType) check.errors.push({ stage: 'bug', field: null, code: 'TYPE_NOT_FOUND' });
    if (check.errors.length) throw new BadRequestException({ code: 'MAPPING_INVALID', ...check });

    await this.db.withTenant(ctx, async (tx) => {
      // US-1802: one tool per project. The first mapping makes Azure DevOps the project's tool.
      const [{ project_tool: tool }] = await tx.$queryRaw<[{ project_tool: string | null }]>`SELECT project_tool FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      if (tool && tool !== KIND) throw new ConflictException({ code: 'OTHER_TOOL_CHOSEN', tool });
      if (!tool) {
        await tx.project.update({ where: { id: projectId }, data: { projectTool: KIND } });
        await this.audit.record(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: 'project.tool_chosen', recordType: 'Project', recordId: projectId, correlationId: ctx.correlationId, details: { from: null, to: KIND } });
      }
      const data = {
        connectionId: connection.id,
        adoProjectId: details.project.id,
        adoProjectName: details.project.name,
        areaPath,
        process: details.process,
        processName: details.processName,
        types: types as object,
        taskType: taskType ?? null,
        bugType: bugType ?? null,
        updatedById: ctx.userId,
      };
      const saved = await tx.toolMapping.upsert({
        where: { tenantId_projectId_system: { tenantId: ctx.tenantId, projectId, system: KIND } },
        create: { ...data, tenantId: ctx.tenantId, projectId, system: KIND, createdById: ctx.userId },
        update: data,
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.ado_mapped',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { mappingId: saved.id, adoProject: details.project.name, areaPath, process: details.process, types: Object.fromEntries(SYNCED_STAGES.map((s) => [s, types[s].type])), taskType: taskType ?? null, bugType: bugType ?? null, warnings: check.warnings.length },
      });
    });
    return { ...(await this.mapping(ctx, projectId)), warnings: check.warnings };
  }

  async removeMapping(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    await this.db.withTenant(ctx, async (tx) => {
      const existing = await tx.toolMapping.findUnique({ where: { tenantId_projectId_system: { tenantId: ctx.tenantId, projectId, system: KIND } } });
      if (!existing) throw new NotFoundException({ code: 'NOT_FOUND' });
      await tx.toolMapping.delete({ where: { id: existing.id } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.ado_unmapped',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { adoProject: existing.adoProjectName, areaPath: existing.areaPath },
      });
    });
  }

  private async details(target: AdoTarget, adoProjectId: string) {
    const projects = await this.ado.listProjects(target);
    const project = projects.find((p) => p.id.toLowerCase() === adoProjectId.toLowerCase());
    if (!project) throw new NotFoundException({ code: 'ADO_PROJECT_NOT_FOUND' });
    const [process, areaPaths, workItemTypes] = await Promise.all([
      this.ado.projectProcess(target, project.id),
      this.ado.areaPaths(target, project.id),
      this.ado.workItemTypes(target, project.id),
    ]);
    const kind = processKind(process.typeId, process.parentTypeId);
    // A customised process starts from whichever ready-made mapping fits its types better.
    const base = kind === 'custom' ? (workItemTypes.some((t) => t.name === 'Product Backlog Item') ? 'scrum' : 'agile') : kind;
    const suggested = defaultTypes(base);
    return {
      project,
      process: kind,
      processName: process.name,
      areaPaths,
      workItemTypes,
      suggested,
      // US-1105: tasks become Tasks when the process has them.
      suggestedTaskType: workItemTypes.find((t) => t.name === 'Task')?.name ?? null,
      suggestedBugType: workItemTypes.find((t) => t.name === 'Bug')?.name ?? null,
      check: checkMapping(suggested, workItemTypes, false),
    };
  }

  private row(tx: Tx) {
    return tx.integrationConnection.findFirst({ where: { kind: KIND } });
  }

  private present(row: { id: string; status: string; settings: unknown; secretRef: string | null; lastTestedAt: Date | null; lastTestOk: boolean | null; lastTestMessage: string | null; updatedAt: Date }) {
    const s = row.settings as AdoSettings;
    return {
      id: row.id,
      status: row.status,
      organizationUrl: s.organizationUrl,
      authMethod: s.authMethod,
      entraTenantId: s.entraTenantId ?? null,
      clientId: s.clientId ?? null,
      hasSecret: Boolean(row.secretRef),
      lastTestedAt: row.lastTestedAt,
      lastTestOk: row.lastTestOk,
      lastTestMessage: row.lastTestMessage,
      updatedAt: row.updatedAt,
    };
  }
}
