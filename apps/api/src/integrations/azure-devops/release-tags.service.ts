import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { releaseSlug } from '../../exports/release-notes.js';
import { ADO_CLIENT } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import type { AdoClient } from './ado-client.js';
import { AzureDevOpsService } from './azure-devops.service.js';
import { mappingInUse } from '../project-tools/tools.js';

const SYSTEM = 'azure_devops';
const TAGS = 'System.Tags';

/** The tag an approved release puts on its items' work items (decision Q6): "released-mobile-onboarding-1.0". */
export const releaseTag = (name: string, code: string) => `released-${releaseSlug(name, code)}`;

const tagsOf = (v: unknown) =>
  String(v ?? '')
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);

/**
 * F16.2 (US-1607): when a release is approved, the work items of the items
 * it covers get a tag with the release's name. Only the tag is added; the
 * state stays with the team (decision Q6).
 */
@Injectable()
export class AdoReleaseTagsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connection: AzureDevOpsService,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
  ) {}

  /** Called in the release's approval transaction, after its items are marked. */
  async onApproved(tx: Tx, ctx: TenantContext, release: { id: string; projectId: string }, version: number) {
    const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(release.projectId, SYSTEM), select: { connection: { select: { status: true } } } });
    if (mapping?.connection.status !== 'active') return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: release.projectId,
      itemId: release.id,
      kind: 'tag_release',
      dedupeKey: `release-tag:${release.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  /** The sync job handler for tag_release: adding a tag twice changes nothing. */
  async tag(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { release, refs, mapping } = await this.db.withTenant(ctx, async (tx) => {
      const release = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true } });
      const rows = await tx.itemRelease.findMany({ where: { releaseId: job.itemId! }, select: { itemId: true, releaseName: true } });
      const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(job.projectId, SYSTEM), select: { adoProjectId: true, adoProjectName: true } });
      const refs = await tx.externalReference.findMany({ where: { itemId: { in: rows.map((r) => r.itemId) }, system: SYSTEM }, select: { externalId: true, externalProject: true } });
      return { release: release && { ...release, name: rows[0]?.releaseName ?? release.code }, refs, mapping };
    });
    if (!release) throw new SyncError('NO_ITEM', 'The release no longer exists.', false);
    if (!mapping) throw new SyncError('NOT_MAPPED', 'The project is not mapped to an Azure DevOps project.', false);
    const ids = refs.filter((r) => r.externalProject === mapping.adoProjectId).map((r) => Number(r.externalId));
    if (!ids.length) return { tagged: 0, upToDate: 0 };
    const tag = releaseTag(release.name, release.code);
    const { target } = await this.connection.target(ctx);
    let tagged = 0;
    let upToDate = 0;
    for (let i = 0; i < ids.length; i += 200) {
      for (const wi of await this.ado.getWorkItems(target, ids.slice(i, i + 200))) {
        const tags = tagsOf(wi.fields[TAGS]);
        if (tags.includes(tag)) {
          upToDate++;
          continue;
        }
        await this.ado.updateWorkItem(target, wi.id, [{ op: 'add', path: `/fields/${TAGS}`, value: [...tags, tag].join('; ') }]);
        tagged++;
      }
    }
    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: 'release.tagged_in_ado',
        recordType: 'Item',
        recordId: release.id,
        correlationId: ctx.correlationId,
        details: { code: release.code, tag, adoProject: mapping.adoProjectName, tagged, upToDate },
      }),
    );
    return { tag, tagged, upToDate };
  }
}
