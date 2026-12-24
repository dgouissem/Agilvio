import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { ToolMappingService } from './mapping.service.js';
import { ToolReadBackService } from './read-back.service.js';
import { ToolSendService } from './send.service.js';

/** F18.2: a project's mapping to its tool, and each item's ticket there. */
@Controller('projects/:id')
@UseGuards(TenantGuard, PermissionGuard)
export class TicketsController {
  constructor(
    private readonly mappings: ToolMappingService,
    private readonly send: ToolSendService,
    private readonly readBack: ToolReadBackService,
  ) {}

  @Get('project-tool/mapping')
  @Requires({ on: 'project', action: 'administer' })
  mapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Query('tool') tool?: string) {
    return this.mappings.mapping(ctx, projectId, tool);
  }

  @Put('project-tool/mapping')
  @Requires({ on: 'project', action: 'administer' })
  save(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.mappings.save(ctx, projectId, body);
  }

  @Delete('project-tool/mapping')
  @HttpCode(204)
  @Requires({ on: 'project', action: 'administer' })
  remove(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Query('tool') tool?: string) {
    return this.mappings.remove(ctx, projectId, tool);
  }

  /** US-1804: the problems of a mapping, before it is saved. */
  @Post('project-tool/mapping/check')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  check(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.mappings.check(ctx, projectId, body);
  }

  @Get('project-tool/projects')
  @Requires({ on: 'project', action: 'administer' })
  toolProjects(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Query('tool') tool?: string) {
    return this.mappings.toolProjects(ctx, projectId, tool);
  }

  @Get('project-tool/projects/:toolProjectId')
  @Requires({ on: 'project', action: 'administer' })
  toolProject(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('toolProjectId') toolProjectId: string, @Query('tool') tool?: string) {
    return this.mappings.toolProject(ctx, projectId, toolProjectId, tool);
  }

  /** US-607: what sending the already-approved items would do. */
  @Get('project-tool/backfill')
  @Requires({ on: 'project', action: 'administer' })
  backfillPreview(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.send.backfillPreview(ctx, projectId);
  }

  @Post('project-tool/backfill')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  backfill(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.send.backfill(ctx, projectId);
  }

  /** US-605: the item's ticket and its last send. */
  @Get('items/:itemId/ticket')
  @Requires({ on: 'project', action: 'view' })
  forItem(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.send.forItem(ctx, projectId, itemId);
  }

  /** US-610: link an existing ticket to the item. */
  @Post('items/:itemId/ticket/link')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  async link(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    await this.readBack.link(ctx, projectId, itemId, body);
    return this.send.forItem(ctx, projectId, itemId);
  }

  /** US-609: the owner decides on an edit made in the tool. */
  @Post('items/:itemId/ticket/proposals/:proposalId')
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
}
