import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { TraceService } from './trace.service.js';

/** Traceability (US-412 to US-414). The service checks the item's stage. */
@Controller('projects/:id/items/:itemId')
@UseGuards(TenantGuard, PermissionGuard)
export class TraceController {
  constructor(private readonly trace: TraceService) {}

  @Get('trace')
  @Requires({ on: 'project', action: 'view' })
  get(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.trace.trace(ctx, projectId, itemId);
  }

  @Post('links')
  @Requires({ on: 'project', action: 'view' })
  link(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.trace.link(ctx, projectId, itemId, body);
  }

  @Delete('links/:linkId')
  @Requires({ on: 'project', action: 'view' })
  unlink(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ) {
    return this.trace.unlink(ctx, projectId, itemId, linkId);
  }
}
