import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { AzureDevOpsService } from './azure-devops.service.js';
import { AdoReadBackService } from './read-back.service.js';
import { AdoSendService } from './send.service.js';

/** Azure DevOps connection (US-601), project mapping (US-602) and field ownership (US-603). */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class AzureDevOpsController {
  constructor(
    private readonly ado: AzureDevOpsService,
    private readonly send: AdoSendService,
    private readonly readBack: AdoReadBackService,
  ) {}

  /** US-610: link an existing work item to the item. */
  @Post('projects/:id/items/:itemId/azure-devops/link')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  async link(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    await this.readBack.link(ctx, projectId, itemId, body);
    return this.send.forItem(ctx, projectId, itemId);
  }

  /** US-609: the owner decides on an edit made in Azure DevOps. */
  @Post('projects/:id/items/:itemId/azure-devops/proposals/:proposalId')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  decideProposal(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('proposalId', ParseUUIDPipe) proposalId: string,
    @Body() body: unknown,
  ) {
    return this.readBack.decide(ctx, projectId, itemId, proposalId, body);
  }

  /** US-605: the item's work item in Azure DevOps and its last send. */
  @Get('projects/:id/items/:itemId/azure-devops')
  @Requires({ on: 'project', action: 'view' })
  forItem(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.send.forItem(ctx, projectId, itemId);
  }

  /** US-607: what sending the already-approved items would do. */
  @Get('projects/:id/azure-devops/backfill')
  @Requires({ on: 'project', action: 'administer' })
  backfillPreview(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.send.backfillPreview(ctx, projectId);
  }

  @Post('projects/:id/azure-devops/backfill')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  backfill(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.send.backfill(ctx, projectId);
  }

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
