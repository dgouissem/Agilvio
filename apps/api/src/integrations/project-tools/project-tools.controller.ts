import { Body, Controller, Get, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { ProjectToolsService } from './project-tools.service.js';

/** F18.1: which project tools the company has (US-1801) and which one a project uses (US-1802). */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class ProjectToolsController {
  constructor(private readonly tools: ProjectToolsService) {}

  @Get('tenant/project-tools')
  @Requires({ on: 'tenant', action: 'administer' })
  forCompany(@Ctx() ctx: TenantContext) {
    return this.tools.forCompany(ctx);
  }

  @Get('projects/:id/project-tool')
  @Requires({ on: 'project', action: 'administer' })
  forProject(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.tools.forProject(ctx, projectId);
  }

  @Put('projects/:id/project-tool')
  @Requires({ on: 'project', action: 'administer' })
  choose(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.tools.choose(ctx, projectId, body);
  }
}
