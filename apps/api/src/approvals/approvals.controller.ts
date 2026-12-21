import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ApprovalsService } from './approvals.service.js';

@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  /** The company's approval rules in force: tenant admins and project admins. */
  @Get('approval-rules')
  @Requires({ on: 'tenant', action: 'view_people' })
  current(@Ctx() ctx: TenantContext) {
    return this.approvals.current(ctx);
  }

  /** Stages this project can't get approved, e.g. no Solution Architect. */
  @Get('projects/:id/approval-check')
  @Requires({ on: 'project', action: 'view' })
  projectCheck(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.approvals.projectCheck(ctx, projectId);
  }
}
