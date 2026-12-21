import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { WorkService } from './work.service.js';

/** Dashboard and navigator (US-408, US-409), My work (US-410), search (US-411). */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class WorkController {
  constructor(private readonly work: WorkService) {}

  @Get('projects/:id/dashboard')
  @Requires({ on: 'project', action: 'view' })
  dashboard(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.work.dashboard(ctx, projectId);
  }

  @Get('me/work')
  @NoPermissionNeeded("returns only the caller's own drafts, reviews and mentions")
  myWork(@Ctx() ctx: TenantContext) {
    return this.work.myWork(ctx);
  }

  @Get('items/search')
  @NoPermissionNeeded('searches only the projects the caller is a member of')
  search(@Ctx() ctx: TenantContext, @Query() query: Record<string, string>) {
    return this.work.search(ctx, query);
  }
}
