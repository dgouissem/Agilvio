import { Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ItemMovesService } from './item-moves.service.js';
import { ItemsService } from './items.service.js';

/**
 * The guard checks the project; the service then checks the stage-specific
 * action (create, edit) once it knows the item's stage.
 */
@Controller('projects/:id/items')
@UseGuards(TenantGuard, PermissionGuard)
export class ItemsController {
  constructor(
    private readonly items: ItemsService,
    private readonly moves: ItemMovesService,
  ) {}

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

  /** Submit for review (US-211): the checks run first; errors stop it. */
  @Post(':itemId/submit')
  @Requires({ on: 'project', action: 'view' })
  submit(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.moves.submit(ctx, projectId, itemId, body);
  }

  @Post(':itemId/withdraw')
  @Requires({ on: 'project', action: 'view' })
  withdraw(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.moves.withdraw(ctx, projectId, itemId, body);
  }

  /** Reopen an approved item as a new draft version (US-213). */
  @Post(':itemId/reopen')
  @Requires({ on: 'project', action: 'view' })
  reopen(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.moves.reopen(ctx, projectId, itemId, body);
  }

  /** Set the Blocked flag with a reason (US-212). */
  @Put(':itemId/blocked')
  @Requires({ on: 'project', action: 'view' })
  block(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.moves.block(ctx, projectId, itemId, body);
  }

  @Delete(':itemId/blocked')
  @Requires({ on: 'project', action: 'view' })
  unblock(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.moves.unblock(ctx, projectId, itemId);
  }

  /** One version, to show or compare with another (US-214). */
  @Get(':itemId/versions/:number')
  @Requires({ on: 'project', action: 'view' })
  version(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('number', ParseIntPipe) number: number,
  ) {
    return this.moves.version(ctx, projectId, itemId, number);
  }
}
