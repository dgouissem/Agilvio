import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { isUuid } from '../db/tenant-db.service.js';
import { Reflector } from '@nestjs/core';
import type { AppRequest, RequestContext } from '../common/request-context.js';
import { PermissionService } from './permission.service.js';
import { REQUIRES, type Requirement } from './requires.decorator.js';

/** Enforces @Requires on every endpoint that declares it (US-110). */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissions: PermissionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requirement = this.reflector.get<Requirement | undefined>(REQUIRES, context.getHandler());
    if (!requirement) return true; // the route coverage test makes sure this is deliberate
    const req = context.switchToHttp().getRequest<AppRequest>();
    const ctx = req.ctx as RequestContext;

    switch (requirement.on) {
      case 'self':
        return true;
      case 'platform':
        if (!ctx.platformOperator) throw new ForbiddenException({ code: 'FORBIDDEN', reason: 'PLATFORM_ONLY' });
        return true;
      case 'tenant':
        await this.permissions.assertTenant(ctx, requirement.action);
        return true;
      case 'project': {
        const projectId = req.params[requirement.param ?? 'id'];
        if (!isUuid(projectId)) throw new NotFoundException({ code: 'NOT_FOUND' });
        await this.permissions.assertProject(ctx, projectId, requirement.action);
        return true;
      }
    }
  }
}
