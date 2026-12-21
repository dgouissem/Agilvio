import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { RecordsService } from './records.service.js';

/**
 * Risks, dependencies and decisions (US-407). The guard checks the project;
 * the service checks the stage of the item a record is linked to.
 */
@Controller('projects/:id')
@UseGuards(TenantGuard, PermissionGuard)
export class RecordsController {
  constructor(private readonly records: RecordsService) {}

  @Get('records')
  @Requires({ on: 'project', action: 'view' })
  list(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.records.list(ctx, projectId);
  }

  @Patch('records/:recordId')
  @Requires({ on: 'project', action: 'view' })
  update(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Body() body: unknown,
  ) {
    return this.records.update(ctx, projectId, recordId, body);
  }

  @Get('items/:itemId/records')
  @Requires({ on: 'project', action: 'view' })
  forItem(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.records.forItem(ctx, projectId, itemId);
  }

  @Post('items/:itemId/records')
  @Requires({ on: 'project', action: 'view' })
  create(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.records.create(ctx, projectId, itemId, body);
  }

  @Post('items/:itemId/records/:recordId')
  @Requires({ on: 'project', action: 'view' })
  link(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
  ) {
    return this.records.link(ctx, projectId, itemId, recordId);
  }

  @Delete('items/:itemId/records/:recordId')
  @Requires({ on: 'project', action: 'view' })
  unlink(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
  ) {
    return this.records.unlink(ctx, projectId, itemId, recordId);
  }
}
