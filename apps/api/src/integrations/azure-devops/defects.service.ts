import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { ADO_CLIENT, APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { PARENT_LINK, workItemApiUrl, workItemUrl, type AdoClient, type AdoTarget, type AdoWorkItem, type PatchOp } from './ado-client.js';
import { AzureDevOpsService } from './azure-devops.service.js';
import { escapeHtml, identityTag } from './content.js';
import { REMOVED_TAG } from './tasks.service.js';
import { mappingInUse } from '../project-tools/tools.js';

const SYSTEM = 'azure_devops';
export const RUN_STAGE = 'qa_validation';
/** A save waits this long before its defects go, so a defect being typed is sent once. */
export const DEFECT_SEND_DELAY_MS = 30_000;

const F = {
  title: 'System.Title',
  description: 'System.Description',
  repro: 'Microsoft.VSTS.TCM.ReproSteps',
  severity: 'Microsoft.VSTS.Common.Severity',
  tags: 'System.Tags',
  area: 'System.AreaPath',
  state: 'System.State',
  assignee: 'System.AssignedTo',
} as const;

/** The platform's severities, as the Bug's Severity field of the Agile, Scrum and CMMI processes. */
const SEVERITY: Record<string, string> = { critical: '1 - Critical', major: '2 - High', minor: '3 - Medium' };

/** Bug states that mean the defect is fixed (US-1506), in the Agile, Scrum, Basic and CMMI processes. */
const CLOSED_STATES = new Set(['resolved', 'closed', 'done', 'completed']);
export const closedOnBoard = (state: string | null | undefined) => CLOSED_STATES.has((state ?? '').trim().toLowerCase());

const WORDS = {
  en: { case: 'Test case', severity: 'Severity', build: 'Build', environment: 'Environment', footer: 'From QA validation {{code}}' },
  fr: { case: 'Cas de test', severity: 'Gravité', build: 'Build', environment: 'Environnement', footer: 'Issu de la validation QA {{code}}' },
} as const;

/** One defect of a test run, as the form stores it. */
export interface RunDefect {
  key: string;
  title: string;
  severity: string | null;
  caseKey: string | null;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The defects of a run's data that have a number (given on save) and a title. */
export function runDefects(data: unknown): RunDefect[] {
  const rows = (data as Record<string, unknown> | null)?.defects;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const key = typeof row.id === 'string' && /^DEF-\d{2,4}$/.test(row.id) ? row.id : null;
    const title = str(row.title);
    if (!key || !title) return [];
    const severity = typeof row.severity === 'string' && row.severity in SEVERITY ? row.severity : null;
    return [{ key, title, severity, caseKey: str(row.case) }];
  });
}

/** The tag that finds a defect's Bug again after a stop mid-job. */
export const defectTag = (runId: string, key: string) => `${identityTag(runId)}-${key}`;

const tagsOf = (v: unknown) =>
  String(v ?? '')
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);

function personName(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'object') return ((v as { displayName?: string }).displayName ?? null) || null;
  return String(v).replace(/\s*<[^>]*>\s*$/, '').trim() || null;
}

/**
 * F15.2 Defects on the Azure DevOps board (US-1505 and US-1506, decision Q2).
 * A defect saved in a QA validation is sent as a Bug under the work item of
 * its case's story (or the Feature's, for a defect with no case). The
 * platform is in charge of the Bug's title, repro steps and severity;
 * Azure DevOps of its state and assignee, which come back with the
 * project's read-back. A Bug closed on the board makes its defect count as
 * fixed. A defect taken out of the run gets the dp-removed tag; its Bug is
 * never deleted.
 */
@Injectable()
export class AdoDefectsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connection: AzureDevOpsService,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Called in the save's transaction (US-1505): when the run's defects
   * changed and the project sends Bugs, one job is queued a little later.
   */
  async onSaved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string; stage: string }, before: unknown, after: unknown) {
    if (item.stage !== RUN_STAGE) return null;
    const was = JSON.stringify(runDefects(before));
    const now = runDefects(after);
    if (was === JSON.stringify(now)) return null;
    const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(item.projectId, SYSTEM), select: { bugType: true, connection: { select: { status: true } } } });
    if (mapping?.connection.status !== 'active' || !mapping.bugType) return null;
    // A defect taken out still needs its Bug marked, so an empty list is sent too, once something was sent.
    if (!now.length && !(await tx.toolDefect.count({ where: { system: SYSTEM, runId: item.id, removedAt: null } }))) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'push_defects',
      // One job per list of defects: a later job finds the Bugs up to date and calls nothing.
      dedupeKey: `defects:${item.id}:${createHash('sha256').update(JSON.stringify(now)).digest('hex').slice(0, 16)}`,
      payload: {},
      createdById: ctx.userId,
      runAt: new Date(Date.now() + (this.config.SYNC_JOB_SECONDS === 0 ? 0 : DEFECT_SEND_DELAY_MS)),
    });
  }

  /** The sync job handler for push_defects: sends what the run holds when the job runs; never a duplicate. */
  async push(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { mapping, run, version, strategy } = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(job.projectId, SYSTEM) });
      const run = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true, stage: true, projectId: true } });
      const version = run && (await tx.itemVersion.findFirst({ where: { itemId: run.id }, orderBy: { number: 'desc' }, select: { data: true, contentLanguage: true } }));
      const strategyId = str((version?.data as Record<string, unknown> | null)?.strategy);
      const strategy = strategyId
        ? await tx.itemVersion.findFirst({ where: { itemId: strategyId, status: 'approved', item: { projectId: job.projectId, stage: 'test_strategy' } }, orderBy: { number: 'desc' }, select: { data: true } })
        : null;
      return { mapping, run, version, strategy };
    });
    if (!mapping) throw new SyncError('NOT_MAPPED', 'The project is not mapped to an Azure DevOps project.', false);
    if (!mapping.bugType) throw new SyncError('BUGS_NOT_MAPPED', 'The project mapping sends no defects: pick a work item type for defects.', false);
    if (!run || run.stage !== RUN_STAGE || !version) throw new SyncError('NO_ITEM', 'The item is not a QA validation.', false);

    const data = (version.data ?? {}) as Record<string, unknown>;
    const defects = runDefects(data);
    const rows = await this.db.withTenant(ctx, (tx) => tx.toolDefect.findMany({ where: { system: SYSTEM, runId: run.id } }));
    const byKey = new Map(rows.map((r) => [r.defectKey, r]));
    const kept = new Set(defects.map((d) => d.key));
    const dropped = rows.filter((r) => !kept.has(r.defectKey) && !r.removedAt && r.externalProject === mapping.adoProjectId);
    const language = version.contentLanguage === 'fr' ? 'fr' : 'en';
    const strategyData = (strategy?.data ?? {}) as Record<string, unknown>;
    const caseStory = new Map(
      (Array.isArray(strategyData.test_cases) ? strategyData.test_cases : []).flatMap((r) => {
        const row = (r ?? {}) as Record<string, unknown>;
        return str(row.id) && str(row.story) ? [[row.id as string, row.story as string] as const] : [];
      }),
    );
    const plan = defects.map((d) => {
      const story = d.caseKey ? (caseStory.get(d.caseKey) ?? null) : null;
      const hash = createHash('sha256')
        .update(JSON.stringify([d.title, d.severity, d.caseKey, story, str(data.build), str(data.environment), language, mapping.adoProjectId]))
        .digest('hex');
      return { defect: d, story, hash };
    });
    const todo = plan.filter((p) => {
      const row = byKey.get(p.defect.key);
      return !row || row.sentHash !== p.hash || row.removedAt || row.externalProject !== mapping.adoProjectId;
    });
    const counts = { created: 0, updated: 0, removed: 0, upToDate: plan.length - todo.length };
    if (!todo.length && !dropped.length) return counts;

    const { target } = await this.connection.target(ctx);
    const types = await this.ado.workItemTypes(target, mapping.adoProjectId);
    const type = types.find((t) => t.name.toLowerCase() === mapping.bugType!.toLowerCase());
    if (!type) throw new SyncError('MAPPING_INVALID', `Azure DevOps has no work item type "${mapping.bugType}" in ${mapping.adoProjectName}.`, false);
    const has = new Set(type.fields.map((f) => f.referenceName.toLowerCase()));
    const can = (field: string) => has.has(field.toLowerCase());
    const link = `${this.config.WEB_ORIGIN}/projects/${run.projectId}/items/${run.id}`;
    const parents = new Map<string, { workItemId: number; storyId: string | null }>();

    for (const { defect, story, hash } of todo) {
      const parentKey = story ?? '';
      if (!parents.has(parentKey)) parents.set(parentKey, await this.parentWorkItem(ctx, job, story, str(strategyData.feature)));
      const parent = parents.get(parentKey)!;
      const content = this.content(defect, run.code, data, language, link, can);
      const row = byKey.get(defect.key);
      let existingId = row && row.externalProject === mapping.adoProjectId ? row.workItemId : null;
      if (!existingId) existingId = await this.find(target, mapping.adoProjectId, defectTag(run.id, defect.key));
      let workItem: AdoWorkItem;
      if (existingId) {
        const current = await this.ado.getWorkItem(target, existingId);
        const ops: PatchOp[] = [...content];
        const tags = tagsOf(current.fields[F.tags]);
        if (tags.includes(REMOVED_TAG)) ops.push({ op: 'add', path: `/fields/${F.tags}`, value: tags.filter((t) => t !== REMOVED_TAG).join('; ') });
        if (current.parent?.id !== parent.workItemId) {
          if (current.parent) ops.push({ op: 'remove', path: `/relations/${current.parent.index}` });
          ops.push({ op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(target.organizationUrl, parent.workItemId) } });
        }
        workItem = await this.ado.updateWorkItem(target, existingId, ops);
        counts.updated++;
      } else {
        workItem = await this.ado.createWorkItem(target, mapping.adoProjectId, type.name, [
          { op: 'add', path: `/fields/${F.area}`, value: mapping.areaPath },
          ...content,
          { op: 'add', path: `/fields/${F.tags}`, value: [defectTag(run.id, defect.key), run.code].join('; ') },
          { op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(target.organizationUrl, parent.workItemId) } },
        ]);
        counts.created++;
      }
      // Recorded straight away, so a retry after a stop finds it.
      await this.db.withTenant(ctx, (tx) => this.save(tx, ctx, run, defect, parent.storyId, hash, mapping.adoProjectId, target.organizationUrl, workItem));
    }

    for (const row of dropped) {
      const current = await this.ado.getWorkItems(target, [row.workItemId]);
      const tags = tagsOf(current[0]?.fields[F.tags]);
      if (current[0] && !tags.includes(REMOVED_TAG)) await this.ado.updateWorkItem(target, row.workItemId, [{ op: 'add', path: `/fields/${F.tags}`, value: [...tags, REMOVED_TAG].join('; ') }]);
      await this.db.withTenant(ctx, (tx) => tx.toolDefect.update({ where: { id: row.id }, data: { removedAt: new Date() } }));
      counts.removed++;
    }

    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: 'qa_validation.defects_sent_to_ado',
        recordType: 'Item',
        recordId: run.id,
        correlationId: ctx.correlationId,
        details: { code: run.code, adoProject: mapping.adoProjectName, ...counts },
      }),
    );
    return counts;
  }

  /**
   * The work item a defect's Bug goes under: its case's story, else the
   * strategy's Feature. One approved but not sent yet is queued first and
   * this job waits for it.
   */
  private async parentWorkItem(ctx: TenantContext, job: SyncJobRun, storyCode: string | null, featureId: string | null) {
    const found = await this.db.withTenant(ctx, async (tx) => {
      const story = storyCode ? await tx.item.findFirst({ where: { projectId: job.projectId, code: storyCode, stage: 'user_story' }, select: { id: true } }) : null;
      const parentId = story?.id ?? featureId;
      if (!parentId) return { error: 'The defect has no story and the strategy no Feature.' };
      const ref = await tx.externalReference.findFirst({ where: { itemId: parentId, system: SYSTEM }, select: { externalId: true } });
      if (ref) return { workItemId: Number(ref.externalId), storyId: story?.id ?? null };
      const approved = await tx.itemVersion.findFirst({ where: { itemId: parentId, status: 'approved', item: { projectId: job.projectId } }, orderBy: { number: 'desc' }, select: { number: true } });
      if (!approved) return { error: 'The story or Feature has no approved version to send.' };
      await enqueueSyncJob(tx, ctx.tenantId, {
        projectId: job.projectId,
        itemId: parentId,
        kind: 'push_item',
        dedupeKey: `push:${parentId}:v${approved.number}`,
        payload: { version: approved.number, forDefects: job.itemId },
        createdById: ctx.userId,
      });
      return { queued: true };
    });
    if ('workItemId' in found) return { workItemId: found.workItemId!, storyId: found.storyId ?? null };
    if ('queued' in found) throw new SyncError('PARENT_NOT_SENT', 'The story is being sent to Azure DevOps first; this is tried again after it.', true);
    throw new SyncError('NO_ITEM', found.error!, false);
  }

  private async find(target: AdoTarget, projectId: string, tag: string) {
    const ids = await this.ado.findByTag(target, projectId, tag);
    if (!ids.length) return null;
    const items = await this.ado.getWorkItems(target, ids.slice(0, 200));
    const exact = items.filter((w) => tagsOf(w.fields[F.tags]).includes(tag)).map((w) => w.id);
    return exact.length ? Math.min(...exact) : null;
  }

  /** The platform-owned fields of a defect's Bug. */
  private content(d: RunDefect, code: string, data: Record<string, unknown>, language: 'en' | 'fr', link: string, can: (field: string) => boolean): PatchOp[] {
    const w = WORDS[language];
    const line = (label: string, v: string | null) => (v ? `<p><b>${label}</b>: ${escapeHtml(v)}</p>` : '');
    const html = [
      line(w.case, d.caseKey),
      line(w.severity, d.severity),
      line(w.build, str(data.build)),
      line(w.environment, str(data.environment)),
      `<p><i><a href="${escapeHtml(link)}">${escapeHtml(w.footer.replace('{{code}}', code))}</a></i></p>`,
    ].join('');
    const ops: PatchOp[] = [
      { op: 'add', path: `/fields/${F.title}`, value: `${d.key} ${d.title}`.slice(0, 255) },
      { op: 'add', path: `/fields/${can(F.repro) ? F.repro : F.description}`, value: html },
    ];
    if (d.severity && can(F.severity)) ops.push({ op: 'add', path: `/fields/${F.severity}`, value: SEVERITY[d.severity] });
    return ops;
  }

  private async save(
    tx: Tx,
    ctx: TenantContext,
    run: { id: string; projectId: string },
    d: RunDefect,
    storyId: string | null,
    hash: string,
    adoProjectId: string,
    organizationUrl: string,
    wi: AdoWorkItem,
  ) {
    const data = {
      title: d.title.slice(0, 300),
      severity: d.severity,
      caseKey: d.caseKey,
      storyId,
      workItemId: wi.id,
      url: workItemUrl(organizationUrl, adoProjectId, wi.id),
      externalProject: adoProjectId,
      sentHash: hash,
      sentAt: new Date(),
      removedAt: null,
      ...this.board(wi),
    };
    await tx.toolDefect.upsert({
      where: { tenantId_runId_defectKey_system: { system: SYSTEM, tenantId: ctx.tenantId, runId: run.id, defectKey: d.key } },
      create: { tenantId: ctx.tenantId, system: SYSTEM, projectId: run.projectId, runId: run.id, defectKey: d.key, ...data },
      update: data,
    });
  }

  /** What Azure DevOps is in charge of (US-1506); names only, never emails. */
  board(wi: AdoWorkItem) {
    return {
      adoRev: wi.rev,
      adoState: wi.fields[F.state] === undefined || wi.fields[F.state] === null ? null : String(wi.fields[F.state]),
      adoAssignee: personName(wi.fields[F.assignee]),
      adoChangedAt: wi.fields['System.ChangedDate'] ? new Date(String(wi.fields['System.ChangedDate'])) : null,
    };
  }

  /** US-1506: reads a project's Bugs back; called by the project's read-back job. */
  async readBack(ctx: TenantContext, projectId: string, adoProjectId: string, target: AdoTarget) {
    const rows = await this.db.withTenant(ctx, (tx) => tx.toolDefect.findMany({ where: { system: SYSTEM, projectId, externalProject: adoProjectId }, select: { id: true, workItemId: true, adoRev: true, missing: true } }));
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
          if (!row.missing) await tx.toolDefect.update({ where: { id: row.id }, data: { missing: true, readAt: new Date() } });
          continue;
        }
        if (row.adoRev !== wi.rev) changed++;
        await tx.toolDefect.update({ where: { id: row.id }, data: { ...this.board(wi), readAt: new Date(), missing: false } });
      }
    });
    return { read: found.size, changed, missing };
  }

  /** A run's defects as the board shows them (US-1506), for the run's page. */
  async forRun(tx: Tx, runId: string) {
    const rows = await tx.toolDefect.findMany({
      where: { system: SYSTEM, runId },
      orderBy: { defectKey: 'asc' },
      select: { defectKey: true, title: true, severity: true, workItemId: true, url: true, removedAt: true, adoState: true, adoAssignee: true, readAt: true, missing: true },
    });
    return rows.map((r) => ({ ...r, fixedOnBoard: closedOnBoard(r.adoState) }));
  }
}
