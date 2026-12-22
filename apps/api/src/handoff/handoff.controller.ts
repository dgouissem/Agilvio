import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { HandoffService } from './handoff.service.js';

/** Agent hand-off package (US-520) and its modes as separate rights (US-521). */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class HandoffController {
  constructor(private readonly handoff: HandoffService) {}

  @Get('tenant/handoff')
  @Requires({ on: 'tenant', action: 'administer' })
  roles(@Ctx() ctx: TenantContext) {
    return this.handoff.roles(ctx);
  }

  @Put('tenant/handoff')
  @Requires({ on: 'tenant', action: 'administer' })
  setRoles(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.handoff.setRoles(ctx, body);
  }

  /** The person's modes on this item are checked against the company's hand-off roles. */
  @Get('projects/:id/items/:itemId/handoff')
  @Requires({ on: 'project', action: 'view' })
  forItem(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.handoff.forItem(ctx, projectId, itemId);
  }

  @Post('projects/:id/items/:itemId/handoff')
  @Requires({ on: 'project', action: 'view' })
  create(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.handoff.create(ctx, projectId, itemId, body);
  }

  @Get('projects/:id/items/:itemId/handoff/:handoffId')
  @Requires({ on: 'project', action: 'view' })
  get(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('handoffId', ParseUUIDPipe) handoffId: string,
  ) {
    return this.handoff.get(ctx, projectId, itemId, handoffId);
  }
}
