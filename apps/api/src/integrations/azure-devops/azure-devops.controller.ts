import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { AzureDevOpsService } from './azure-devops.service.js';

/** Azure DevOps connection (US-601), project mapping (US-602) and field ownership (US-603). */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class AzureDevOpsController {
  constructor(private readonly ado: AzureDevOpsService) {}

  @Get('tenant/azure-devops')
  @Requires({ on: 'tenant', action: 'administer' })
  connection(@Ctx() ctx: TenantContext) {
    return this.ado.connection(ctx);
  }

  @Put('tenant/azure-devops')
  @Requires({ on: 'tenant', action: 'administer' })
  connect(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.ado.connect(ctx, body);
  }

  @Post('tenant/azure-devops/test')
  @HttpCode(200)
  @Requires({ on: 'tenant', action: 'administer' })
  test(@Ctx() ctx: TenantContext) {
    return this.ado.test(ctx);
  }

  @Delete('tenant/azure-devops')
  @Requires({ on: 'tenant', action: 'administer' })
  disconnect(@Ctx() ctx: TenantContext) {
    return this.ado.disconnect(ctx);
  }

  @Get('projects/:id/azure-devops')
  @Requires({ on: 'project', action: 'administer' })
  mapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.ado.mapping(ctx, projectId);
  }

  @Get('projects/:id/azure-devops/projects')
  @Requires({ on: 'project', action: 'administer' })
  adoProjects(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.ado.adoProjects(ctx, projectId);
  }

  @Get('projects/:id/azure-devops/projects/:adoProjectId')
  @Requires({ on: 'project', action: 'administer' })
  adoProject(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('adoProjectId') adoProjectId: string) {
    return this.ado.adoProjectDetails(ctx, projectId, adoProjectId);
  }

  @Put('projects/:id/azure-devops')
  @Requires({ on: 'project', action: 'administer' })
  saveMapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.ado.saveMapping(ctx, projectId, body);
  }

  @Delete('projects/:id/azure-devops')
  @HttpCode(204)
  @Requires({ on: 'project', action: 'administer' })
  removeMapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.ado.removeMapping(ctx, projectId);
  }
}
