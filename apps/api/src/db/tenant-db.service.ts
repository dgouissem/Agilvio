import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';

export type Tx = Prisma.TransactionClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The only way the API touches company-owned data (ADR 0001, 0002).
 *
 * Each call opens a transaction and sets app.tenant_id and app.user_id with
 * set_config(..., true), which lasts for that transaction only. Settings are
 * never left on a pooled connection, so the next request can't inherit them.
 */
@Injectable()
export class TenantDb {
  constructor(private readonly prisma: PrismaService) {}

  /** Run fn with the active company set. Row-level security filters to it. */
  withTenant<T>(scope: { tenantId: string; userId?: string }, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertUuid(scope.tenantId, 'tenantId');
    if (scope.userId) assertUuid(scope.userId, 'userId');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${scope.tenantId}, true),
                                set_config('app.user_id', ${scope.userId ?? ''}, true)`;
      return fn(tx);
    });
  }

  /**
   * Run fn as a person with no active company. Only the person's own
   * memberships and companies are visible; company-owned tables raise an error.
   */
  withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertUuid(userId, 'userId');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
      return fn(tx);
    });
  }

  /** Global tables only (users). Company-owned tables raise an error here. */
  global<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((tx) => fn(tx));
  }
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function assertUuid(value: string, name: string) {
  if (!isUuid(value)) throw new Error(`${name} must be a UUID`);
}
