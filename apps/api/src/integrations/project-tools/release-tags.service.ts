import { Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { releaseSlug } from '../../exports/release-notes.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { mappingForJob, ToolConnectors } from './connectors.js';

/** The label an approved release puts on its items' tickets (decision Q6): "released-mobile-onboarding-1.0". */
export const releaseTag = (name: string, code: string) => `released-${releaseSlug(name, code)}`;

/**
 * F16.2 (US-1607): when a release is approved, the tickets of the items it
 * covers get a label with the release's name. Only the label is added; the
 * state stays with the team (decision Q6).
 */
@Injectable()
export class ToolReleaseTagsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
  ) {}

  /** Called in the release's approval transaction, after its items are marked. */
  async onApproved(tx: Tx, ctx: TenantContext, release: { id: string; projectId: string }, version: number) {
    if (!(await this.connectors.readyToSend(tx, release.projectId))) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: release.projectId,
      itemId: release.id,
      kind: 'tag_release',
      dedupeKey: `release-tag:${release.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  /** The sync job handler for tag_release: adding a label twice changes nothing. */
  async tag(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { release, refs, mapping } = await this.db.withTenant(ctx, async (tx) => {
      const release = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true } });
      if (!release) throw new SyncError('NO_ITEM', 'The release no longer exists.', false);
      const mapping = await mappingForJob(tx, job.projectId);
      const rows = await tx.itemRelease.findMany({ where: { releaseId: job.itemId! }, select: { itemId: true, releaseName: true } });
      const refs = await tx.externalReference.findMany({
        where: { itemId: { in: rows.map((r) => r.itemId) }, system: mapping.tool, externalProject: mapping.externalProjectId },
        select: { externalId: true },
      });
      return { release: { ...release, name: rows[0]?.releaseName ?? release.code }, refs, mapping };
    });
    if (!refs.length) return { tagged: 0, upToDate: 0 };
    const tag = releaseTag(release.name, release.code);
    const session = await this.connectors.open(ctx, mapping);
    const { added: tagged, upToDate } = await session.addLabel(
      refs.map((r) => r.externalId),
      tag,
    );
    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: 'release.tagged_in_tool',
        recordType: 'Item',
        recordId: release.id,
        correlationId: ctx.correlationId,
        details: { tool: mapping.tool, code: release.code, tag, toolProject: mapping.externalProjectName, tagged, upToDate },
      }),
    );
    return { tag, tagged, upToDate };
  }
}
