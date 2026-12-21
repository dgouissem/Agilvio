import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ItemsService } from './items.service.js';

/**
 * The guard checks the project; the service then checks the stage-specific
 * action (create, edit) once it knows the item's stage.
 */
@Controller('projects/:id/items')
@UseGuards(TenantGuard, PermissionGuard)
export class ItemsController {
  constructor(private readonly items: ItemsService) {}

  @Get()
  @Requires({ on: 'project', action: 'view' })
  list(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.items.list(ctx, projectId);
  }

  @Post()
  @Requires({ on: 'project', action: 'view' })
  create(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.items.create(ctx, projectId, body);
  }

  @Get(':itemId')
  @Requires({ on: 'project', action: 'view' })
  get(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.items.get(ctx, projectId, itemId);
  }

  @Put(':itemId/draft')
  @Requires({ on: 'project', action: 'view' })
  save(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.items.saveDraft(ctx, projectId, itemId, body);
  }

  /** Checks on Submit, run on demand until Submit exists (US-209). */
  @Post(':itemId/check')
  @Requires({ on: 'project', action: 'view' })
  check(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.items.check(ctx, projectId, itemId);
  }
}
