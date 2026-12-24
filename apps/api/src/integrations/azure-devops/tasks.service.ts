import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { ADO_CLIENT, APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { AdoError, PARENT_LINK, workItemApiUrl, workItemUrl, type AdoClient, type AdoTarget, type AdoWorkItem, type PatchOp } from './ado-client.js';
import { AzureDevOpsService } from './azure-devops.service.js';
import { escapeHtml, identityTag } from './content.js';
import { mappingInUse } from '../project-tools/tools.js';

const SYSTEM = 'azure_devops';
const PLAN_STAGE = 'development_preparation';
/** Put on a dropped task when its process has no Removed state (US-1107). */
export const REMOVED_TAG = 'dp-removed';
const REMOVED_STATE = 'Removed';

/** Fields a task is written with, when its type has them. */
const F = {
  title: 'System.Title',
  description: 'System.Description',
  tags: 'System.Tags',
  area: 'System.AreaPath',
  state: 'System.State',
  assignee: 'System.AssignedTo',
  original: 'Microsoft.VSTS.Scheduling.OriginalEstimate',
  remaining: 'Microsoft.VSTS.Scheduling.RemainingWork',
  activity: 'Microsoft.VSTS.Common.Activity',
} as const;

/** The task kinds of the plan form, as Azure DevOps activities. */
const ACTIVITY: Record<string, string> = { development: 'Development', test: 'Testing', devops: 'Deployment', documentation: 'Documentation' };

const WORDS = {
  en: { component: 'Component', kind: 'Kind', estimate: 'Estimate', hours: 'hours', footer: 'From development plan {{code}}, approved version {{version}}' },
  fr: { component: 'Composant', kind: 'Type', estimate: 'Estimation', hours: 'heures', footer: 'Issu du plan de développement {{code}}, version approuvée {{version}}' },
} as const;

/** One task of an approved plan, as the form stores it. */
export interface PlanTask {
  key: string;
  task: string;
  kind: string | null;
  component: string | null;
  estimate: number | null;
}

/** The tasks of a plan's data that have a number (given on save). */
export function planTasks(data: unknown): PlanTask[] {
  const rows = (data as Record<string, unknown> | null)?.tasks;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const key = typeof row.id === 'string' && /^TSK-\d{2,4}$/.test(row.id) ? row.id : null;
    if (!key) return [];
    return [
      {
        key,
        task: typeof row.task === 'string' && row.task.trim() ? row.task.trim() : key,
        kind: typeof row.kind === 'string' ? row.kind : null,
        component: typeof row.component === 'string' ? row.component : null,
        estimate: typeof row.estimate === 'number' ? row.estimate : null,
      },
    ];
  });
}

/** The tag that finds a task's work item again after a stop mid-job (US-1105). */
export const taskTag = (planId: string, key: string) => `${identityTag(planId)}-${key}`;

const tagsOf = (v: unknown) =>
  String(v ?? '')
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);

/** An identity field holds a person: only the name is kept, never the email. */
function personName(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'object') return ((v as { displayName?: string }).displayName ?? null) || null;
  return String(v).replace(/\s*<[^>]*>\s*$/, '').trim() || null;
}
const num = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/**
 * F11.2 Tasks on the Azure DevOps board (US-1105 to US-1107, decision Q3).
 * When a development plan is approved, one sync job sends its tasks as
 * Azure DevOps Tasks under the story's work item. The platform is in charge
 * of a task's title, description and estimate; Azure DevOps of its state,
 * assignee and remaining work, which come back with the read-back (US-1106).
 * A task a newer approved plan drops is marked removed, never deleted.
 */
@Injectable()
export class AdoTasksService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connection: AzureDevOpsService,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Called in the approval's transaction: one job per plan version, when the project sends tasks. */
  async onApproved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string; stage: string }, version: number) {
    if (item.stage !== PLAN_STAGE) return null;
    const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(item.projectId, SYSTEM), select: { taskType: true, connection: { select: { status: true } } } });
    if (mapping?.connection.status !== 'active' || !mapping.taskType) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'push_tasks',
      dedupeKey: `tasks:${item.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  /** The sync job handler for push_tasks: safe to run twice, never a duplicate (US-1105). */
  async push(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const loaded = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(job.projectId, SYSTEM) });
      const plan = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true, stage: true, projectId: true } });
      const version = plan && (await tx.itemVersion.findFirst({ where: { itemId: plan.id, status: 'approved' }, orderBy: { number: 'desc' } }));
      return { mapping, plan, version };
    });
    const { mapping, plan, version } = loaded;
    if (!mapping) throw new SyncError('NOT_MAPPED', 'The project is not mapped to an Azure DevOps project.', false);
    if (!mapping.taskType) throw new SyncError('TASKS_NOT_MAPPED', 'The project mapping sends no tasks: pick a work item type for tasks.', false);
    if (!plan || plan.stage !== PLAN_STAGE) throw new SyncError('NO_ITEM', 'The item is not a development plan.', false);
    if (!version) return { skipped: 'not_approved' };

    const storyWorkItem = await this.storyWorkItem(ctx, job, version.data);
    const { target } = await this.connection.target(ctx);
    const types = await this.ado.workItemTypes(target, mapping.adoProjectId);
    const type = types.find((t) => t.name.toLowerCase() === mapping.taskType!.toLowerCase());
    if (!type) throw new SyncError('MAPPING_INVALID', `Azure DevOps has no work item type "${mapping.taskType}" in ${mapping.adoProjectName}.`, false);
    const has = new Set(type.fields.map((f) => f.referenceName.toLowerCase()));
    const can = (field: string) => has.has(field.toLowerCase());

    const tasks = planTasks(version.data);
    const language = version.contentLanguage === 'fr' ? 'fr' : 'en';
    const link = `${this.config.WEB_ORIGIN}/projects/${plan.projectId}/items/${plan.id}`;
    const rows = await this.db.withTenant(ctx, (tx) => tx.toolTask.findMany({ where: { system: SYSTEM, planId: plan.id } }));
    const byKey = new Map(rows.map((r) => [r.taskKey, r]));
    let states: string[] | null = null;
    const statesOf = async () => (states ??= await this.ado.workItemTypeStates(target, mapping.adoProjectId, type.name));
    const counts = { created: 0, updated: 0, removed: 0, upToDate: 0 };

    for (const task of tasks) {
      const row = byKey.get(task.key);
      if (row && row.externalProject === mapping.adoProjectId && row.sentVersion >= version.number && !row.removedAt) {
        counts.upToDate++;
        continue;
      }
      const content = this.content(task, plan.code, version.number, language, link, can);
      let existingId = row && row.externalProject === mapping.adoProjectId ? row.workItemId : null;
      if (!existingId) existingId = await this.find(target, mapping.adoProjectId, taskTag(plan.id, task.key));
      let workItem: AdoWorkItem;
      if (existingId) {
        const current = await this.ado.getWorkItem(target, existingId);
        const ops: PatchOp[] = [...content];
        const tags = tagsOf(current.fields[F.tags]);
        // Back in a newer plan: the task is put back on the board (US-1107).
        if (row?.removedHow === 'state' || current.fields[F.state] === REMOVED_STATE) {
          const first = (await statesOf()).find((s) => s !== REMOVED_STATE);
          if (first) ops.push({ op: 'add', path: `/fields/${F.state}`, value: first });
        }
        if (tags.includes(REMOVED_TAG)) ops.push({ op: 'add', path: `/fields/${F.tags}`, value: tags.filter((t) => t !== REMOVED_TAG).join('; ') });
        if (current.parent?.id !== storyWorkItem) {
          if (current.parent) ops.push({ op: 'remove', path: `/relations/${current.parent.index}` });
          ops.push({ op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(target.organizationUrl, storyWorkItem) } });
        }
        workItem = await this.ado.updateWorkItem(target, existingId, ops);
        counts.updated++;
      } else {
        const ops: PatchOp[] = [
          { op: 'add', path: `/fields/${F.area}`, value: mapping.areaPath },
          ...content,
          { op: 'add', path: `/fields/${F.tags}`, value: [taskTag(plan.id, task.key), plan.code].join('; ') },
          { op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(target.organizationUrl, storyWorkItem) } },
        ];
        // Remaining work starts at the estimate; from then on Azure DevOps is in charge of it.
        if (task.estimate !== null && can(F.remaining)) ops.push({ op: 'add', path: `/fields/${F.remaining}`, value: task.estimate });
        workItem = await this.ado.createWorkItem(target, mapping.adoProjectId, type.name, ops);
        counts.created++;
      }
      // Recorded straight away, so a retry after a stop finds it.
      await this.db.withTenant(ctx, (tx) => this.save(tx, ctx, plan, task, version.number, mapping.adoProjectId, target.organizationUrl, workItem));
    }

    // US-1107: tasks the approved plan no longer has.
    const kept = new Set(tasks.map((t) => t.key));
    for (const row of rows) {
      if (kept.has(row.taskKey) || row.removedAt || row.externalProject !== mapping.adoProjectId) continue;
      let how: 'state' | 'tag';
      try {
        const current = await this.ado.getWorkItem(target, row.workItemId);
        if ((await statesOf()).includes(REMOVED_STATE)) {
          how = 'state';
          await this.ado.updateWorkItem(target, row.workItemId, [{ op: 'add', path: `/fields/${F.state}`, value: REMOVED_STATE }]);
        } else {
          how = 'tag';
          const tags = tagsOf(current.fields[F.tags]);
          if (!tags.includes(REMOVED_TAG)) await this.ado.updateWorkItem(target, row.workItemId, [{ op: 'add', path: `/fields/${F.tags}`, value: [...tags, REMOVED_TAG].join('; ') }]);
        }
      } catch (e) {
        // Deleted in Azure DevOps already: nothing left to mark.
        if (!(e instanceof AdoError && e.code === 'ADO_NOT_FOUND')) throw e;
        how = 'tag';
      }
      await this.db.withTenant(ctx, async (tx) => {
        await tx.toolTask.update({ where: { id: row.id }, data: { removedAt: new Date(), removedHow: how } });
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: null,
          action: 'ado_task.removed',
          recordType: 'Item',
          recordId: plan.id,
          correlationId: ctx.correlationId,
          details: { code: plan.code, version: version.number, task: row.taskKey, workItemId: row.workItemId, how },
        });
      });
      counts.removed++;
    }

    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: 'plan.tasks_sent_to_ado',
        recordType: 'Item',
        recordId: plan.id,
        correlationId: ctx.correlationId,
        details: { code: plan.code, version: version.number, workItemId: storyWorkItem, adoProject: mapping.adoProjectName, ...counts },
      }),
    );
    return { version: version.number, storyWorkItem, ...counts };
  }

  /**
   * The story's work item. A story approved but not sent yet is queued first
   * and this job waits for it.
   */
  private async storyWorkItem(ctx: TenantContext, job: SyncJobRun, data: unknown): Promise<number> {
    const storyId = (data as Record<string, unknown> | null)?.story;
    if (typeof storyId !== 'string') throw new SyncError('NO_ITEM', 'The plan names no user story.', false);
    const found = await this.db.withTenant(ctx, async (tx) => {
      const ref = await tx.externalReference.findFirst({ where: { itemId: storyId, system: SYSTEM }, select: { externalId: true } });
      if (ref) return { id: Number(ref.externalId) };
      const story = await tx.item.findFirst({ where: { id: storyId, projectId: job.projectId }, select: { id: true } });
      const approved = story && (await tx.itemVersion.findFirst({ where: { itemId: story.id, status: 'approved' }, orderBy: { number: 'desc' }, select: { number: true } }));
      if (!story || !approved) return { id: null };
      await enqueueSyncJob(tx, ctx.tenantId, {
        projectId: job.projectId,
        itemId: story.id,
        kind: 'push_item',
        dedupeKey: `push:${story.id}:v${approved.number}`,
        payload: { version: approved.number, forTasks: job.itemId },
        createdById: ctx.userId,
      });
      return { id: null, queued: true };
    });
    if (found.id !== null) return found.id;
    if ('queued' in found) throw new SyncError('PARENT_NOT_SENT', 'The user story is being sent to Azure DevOps first; this is tried again after it.', true);
    throw new SyncError('NO_ITEM', 'The user story has no approved version to send.', false);
  }

  /** A work item carrying exactly this tag (the search also matches longer tags). */
  private async find(target: AdoTarget, projectId: string, tag: string) {
    const ids = await this.ado.findByTag(target, projectId, tag);
    if (!ids.length) return null;
    const items = await this.ado.getWorkItems(target, ids.slice(0, 200));
    const exact = items.filter((w) => tagsOf(w.fields[F.tags]).includes(tag)).map((w) => w.id);
    return exact.length ? Math.min(...exact) : null;
  }

  /** The platform-owned fields of a task's work item. */
  private content(task: PlanTask, code: string, version: number, language: 'en' | 'fr', link: string, can: (field: string) => boolean): PatchOp[] {
    const w = WORDS[language];
    const lines = [
      task.component ? `<p><b>${w.component}</b>: ${escapeHtml(task.component)}</p>` : '',
      task.estimate !== null ? `<p><b>${w.estimate}</b>: ${task.estimate} ${w.hours}</p>` : '',
      `<p><i><a href="${escapeHtml(link)}">${escapeHtml(w.footer.replace('{{code}}', code).replace('{{version}}', String(version)))}</a></i></p>`,
    ];
    const ops: PatchOp[] = [
      { op: 'add', path: `/fields/${F.title}`, value: `${task.key} ${task.task}`.slice(0, 255) },
      { op: 'add', path: `/fields/${F.description}`, value: lines.join('') },
    ];
    if (task.estimate !== null && can(F.original)) ops.push({ op: 'add', path: `/fields/${F.original}`, value: task.estimate });
    if (task.kind && ACTIVITY[task.kind] && can(F.activity)) ops.push({ op: 'add', path: `/fields/${F.activity}`, value: ACTIVITY[task.kind] });
    return ops;
  }

  private async save(tx: Tx, ctx: TenantContext, plan: { id: string; projectId: string }, task: PlanTask, version: number, adoProjectId: string, organizationUrl: string, wi: AdoWorkItem) {
    const data = {
      title: task.task.slice(0, 300),
      workItemId: wi.id,
      url: workItemUrl(organizationUrl, adoProjectId, wi.id),
      externalProject: adoProjectId,
      sentVersion: version,
      sentAt: new Date(),
      removedAt: null,
      removedHow: null,
      ...this.board(wi),
    };
    await tx.toolTask.upsert({
      where: { tenantId_planId_taskKey_system: { system: SYSTEM, tenantId: ctx.tenantId, planId: plan.id, taskKey: task.key } },
      create: { tenantId: ctx.tenantId, system: SYSTEM, projectId: plan.projectId, planId: plan.id, taskKey: task.key, ...data },
      update: data,
    });
  }

  /** What Azure DevOps is in charge of (US-1106); names only, never emails. */
  board(wi: AdoWorkItem) {
    return {
      adoRev: wi.rev,
      adoState: wi.fields[F.state] === undefined || wi.fields[F.state] === null ? null : String(wi.fields[F.state]),
      adoAssignee: personName(wi.fields[F.assignee]),
      adoRemainingWork: num(wi.fields[F.remaining]),
      adoChangedAt: wi.fields['System.ChangedDate'] ? new Date(String(wi.fields['System.ChangedDate'])) : null,
    };
  }

  /** US-1106: reads the tasks of a project back; called by the project's read-back job. */
  async readBack(ctx: TenantContext, projectId: string, adoProjectId: string, target: AdoTarget) {
    const rows = await this.db.withTenant(ctx, (tx) => tx.toolTask.findMany({ where: { system: SYSTEM, projectId, externalProject: adoProjectId }, select: { id: true, workItemId: true, adoRev: true, missing: true } }));
    if (!rows.length) return { read: 0, changed: 0, missing: 0 };
    const found = new Map<number, AdoWorkItem>();
    for (let i = 0; i < rows.length; i += 200) {
      for (const w of await this.ado.getWorkItems(target, rows.slice(i, i + 200).map((r) => r.workItemId))) found.set(w.id, w);
    }
    let changed = 0;
    let missing = 0;
    await this.db.withTenant(ctx, async (tx) => {
      for (const row of rows) {
        const wi = found.get(row.workItemId);
        if (!wi) {
          missing++;
          if (!row.missing) await tx.toolTask.update({ where: { id: row.id }, data: { missing: true, readAt: new Date() } });
          continue;
        }
        if (row.adoRev !== wi.rev) changed++;
        await tx.toolTask.update({ where: { id: row.id }, data: { ...this.board(wi), readAt: new Date(), missing: false } });
      }
    });
    return { read: found.size, changed, missing };
  }

  /** The tasks of a plan as the board shows them (US-1106), for the plan's page. */
  forPlan(tx: Tx, planId: string) {
    return tx.toolTask.findMany({
      where: { system: SYSTEM, planId },
      orderBy: { taskKey: 'asc' },
      select: {
        taskKey: true,
        title: true,
        workItemId: true,
        url: true,
        sentVersion: true,
        removedAt: true,
        removedHow: true,
        adoState: true,
        adoAssignee: true,
        adoRemainingWork: true,
        readAt: true,
        missing: true,
      },
    });
  }
}
