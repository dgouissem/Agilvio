import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ExportsService } from './exports.service.js';

/** Markdown export of an item or a stage (US-415 to US-417). */
@Controller('projects/:id/exports')
@UseGuards(TenantGuard, PermissionGuard)
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Post()
  @Requires({ on: 'project', action: 'export' })
  create(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.exports.create(ctx, projectId, body);
  }

  @Get()
  @Requires({ on: 'project', action: 'export' })
  list(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Query('itemId') itemId?: string) {
    const valid = itemId && /^[0-9a-f-]{36}$/i.test(itemId) ? itemId : undefined;
    return this.exports.list(ctx, projectId, valid);
  }

  @Get(':exportId')
  @Requires({ on: 'project', action: 'export' })
  get(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('exportId', ParseUUIDPipe) exportId: string) {
    return this.exports.get(ctx, projectId, exportId);
  }
}
