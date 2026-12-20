import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** What the server knows about the caller, built by the guards. */
export interface RequestContext {
  correlationId: string;
  userId: string;
  email: string;
  platformOperator: boolean;
  /** Set only by TenantGuard, after checking the membership on the server. */
  tenantId?: string;
  tenantAdmin?: boolean;
  /** Set by TenantGuard when a platform operator uses a support grant. */
  supportGrantId?: string;
}

/** A context where the active company is known and checked. */
export type TenantContext = RequestContext & { tenantId: string; tenantAdmin: boolean };

export type AppRequest = Request & { ctx?: Partial<RequestContext> };

export const Ctx = createParamDecorator((_: unknown, execution: ExecutionContext) => {
  const req = execution.switchToHttp().getRequest<AppRequest>();
  return req.ctx as RequestContext;
});
