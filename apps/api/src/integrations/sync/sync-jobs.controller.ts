import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { SyncJobsService } from './sync-jobs.service.js';

/** US-612: a project's sync status page. */
@Controller('projects/:id/sync-jobs')
@UseGuards(TenantGuard, PermissionGuard)
export class SyncJobsController {
  constructor(private readonly jobs: SyncJobsService) {}

  @Get()
  @Requires({ on: 'project', action: 'administer' })
  list(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Query() query: unknown) {
    return this.jobs.list(ctx, projectId, query);
  }

  @Post(':jobId/retry')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  retry(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.jobs.retry(ctx, projectId, jobId);
  }

  @Post(':jobId/resolve')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'administer' })
  resolve(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('jobId', ParseUUIDPipe) jobId: string, @Body() body: unknown) {
    return this.jobs.resolve(ctx, projectId, jobId, body);
  }
}
