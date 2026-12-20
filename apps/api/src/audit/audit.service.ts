import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { Tx } from '../db/tenant-db.service.js';

export interface AuditInput {
  tenantId: string;
  actorUserId?: string | null;
  action: string;
  recordType: string;
  recordId?: string | null;
  outcome?: 'success' | 'denied' | 'failure';
  correlationId?: string | null;
  /** Small structured facts such as role keys. Never item content. */
  details?: Prisma.InputJsonValue;
}

/**
 * Writes append-only audit events inside the caller's transaction, so the
 * event and the change it describes are saved together or not at all.
 * Events never copy item content (spec v0.8 section 9.4).
 */
@Injectable()
export class AuditService {
  record(tx: Tx, input: AuditInput) {
    return tx.auditEvent.create({ data: { outcome: 'success', ...input } });
  }
}
