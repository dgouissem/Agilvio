import type { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { Tx } from '../../db/tenant-db.service.js';

/** GitHub Issues as a project tool has its own row, so publishing documents never depends on it (US-2001). */
export const ISSUES_KIND = 'github_issues';

/** Turns GitHub Issues off; what projects are mapped to is kept. False: it was not on. */
export async function stopIssues(tx: Tx, audit: AuditService, ctx: TenantContext) {
  const row = await tx.integrationConnection.findFirst({ where: { kind: ISSUES_KIND, status: 'active' }, select: { id: true } });
  if (!row) return false;
  await tx.integrationConnection.update({ where: { id: row.id }, data: { status: 'disconnected', updatedById: ctx.userId } });
  await audit.record(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action: 'integration.disconnected',
    recordType: 'IntegrationConnection',
    recordId: row.id,
    correlationId: ctx.correlationId,
    details: { kind: ISSUES_KIND },
  });
  return true;
}
