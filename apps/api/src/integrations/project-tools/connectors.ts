import { Inject, Injectable } from '@nestjs/common';
import type { TenantContext } from '../../common/request-context.js';
import type { Tx } from '../../db/tenant-db.service.js';
import { TOOL_CONNECTORS } from '../../tokens.js';
import { SyncError } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import type { ToolConnector } from './connector.js';
import { isSynced, type ProjectTypes } from './mapping.js';
import { currentMapping, type ProjectTool } from './tools.js';

/** The connectors the platform has; a tool without one cannot be connected yet. */
@Injectable()
export class ToolConnectors {
  constructor(@Inject(TOOL_CONNECTORS) private readonly all: ToolConnector[]) {}

  has(tool: ProjectTool) {
    return this.all.some((c) => c.tool === tool);
  }

  get(tool: ProjectTool) {
    const found = this.all.find((c) => c.tool === tool);
    if (!found) throw new SyncError('NO_HANDLER', `The platform cannot send to ${tool} yet.`, false);
    return found;
  }

  /** Whether the platform sends to the tool, not only maps projects to it. */
  sends(tool: ProjectTool) {
    return this.has(tool) && !this.get(tool).mapsOnly;
  }

  /** The project's mapping, when it can send now. */
  async readyToSend(tx: Tx, projectId: string) {
    const mapping = await currentMapping(tx, projectId);
    return mapping?.connection.status === 'active' && this.sends(mapping.tool) ? mapping : null;
  }

  /** Signs in to the tool's project of a mapping. */
  open(ctx: TenantContext, mapping: ProjectMapping) {
    return this.get(mapping.tool).open(ctx, { id: mapping.externalProjectId, name: mapping.externalProjectName, area: mapping.area, board: mapping.board });
  }
}

export type ProjectMapping = NonNullable<Awaited<ReturnType<typeof currentMapping>>>;

/** The ticket type a stage becomes; null: none. */
export const ticketType = (mapping: Pick<ProjectMapping, 'types'>, stage: string) => (isSynced(stage) ? (mapping.types as unknown as ProjectTypes)[stage].type : null);

/** For a sync job: the mapping of the project's tool, which it cannot run without. */
export async function mappingForJob(tx: Tx, projectId: string) {
  const mapping = await currentMapping(tx, projectId);
  if (!mapping) throw new SyncError('NOT_MAPPED', 'The project is not mapped to a project of its tool.', false);
  return mapping;
}

/**
 * The ticket another ticket goes under. An item approved but not sent yet is
 * queued first ("queued": the caller waits for it); null: it has no approved
 * version to send.
 */
export async function parentTicket(tx: Tx, ctx: TenantContext, mapping: ProjectMapping, itemId: string, why: Record<string, unknown>): Promise<string | 'queued' | null> {
  const item = await tx.item.findFirst({ where: { id: itemId, projectId: mapping.projectId }, select: { stage: true } });
  // A stage that is only a label there has no ticket to go under.
  if (!item || !ticketType(mapping, item.stage)) return null;
  const ref = await tx.externalReference.findFirst({ where: { itemId, system: mapping.tool }, select: { externalId: true } });
  if (ref) return ref.externalId;
  const approved = await tx.itemVersion.findFirst({ where: { itemId, status: 'approved', item: { projectId: mapping.projectId } }, orderBy: { number: 'desc' }, select: { number: true } });
  if (!approved) return null;
  await enqueueSyncJob(tx, ctx.tenantId, {
    projectId: mapping.projectId,
    itemId,
    kind: 'push_item',
    dedupeKey: `push:${itemId}:v${approved.number}`,
    payload: { version: approved.number, ...why },
    createdById: ctx.userId,
  });
  return 'queued';
}

export const parentNotSent = () => new SyncError('PARENT_NOT_SENT', 'The parent is being sent first; this is tried again after it.', true);
export const typeGone = (mapping: ProjectMapping, type: string) => new SyncError('MAPPING_INVALID', `${mapping.externalProjectName} has no ticket type "${type}".`, false);
