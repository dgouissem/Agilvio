import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { AiDraftingService } from '../drafting/drafting.service.js';
import { AiQualityService } from './quality.service.js';

/**
 * AI quality checks (F5.3). The guard checks the project; the services check
 * the item's stage: reading needs view, suggesting additions and dismissing a
 * finding need the owner or a contributor.
 */
@Controller('projects/:id/items/:itemId/ai')
@UseGuards(TenantGuard, PermissionGuard)
export class AiQualityController {
  constructor(
    private readonly quality: AiQualityService,
    private readonly drafting: AiDraftingService,
  ) {}

  @Post('review')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  review(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    return this.quality.review(ctx, projectId, itemId, body);
  }

  @Get('findings')
  @Requires({ on: 'project', action: 'view' })
  findings(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.quality.findings(ctx, projectId, itemId);
  }

  @Post('findings/:findingId/dismiss')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  dismiss(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('findingId', ParseUUIDPipe) findingId: string,
    @Body() body: unknown,
  ) {
    return this.quality.dismiss(ctx, projectId, itemId, findingId, body);
  }

  @Post('complete')
  @Requires({ on: 'project', action: 'view' })
  complete(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    return this.drafting.complete(ctx, projectId, itemId, body);
  }

  @Post('compare')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  compare(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    return this.quality.compareWithParent(ctx, projectId, itemId, body);
  }

  @Post('comments-summary')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  summary(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    return this.quality.summariseComments(ctx, projectId, itemId, body);
  }

  @Post('test-run-summary')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  runSummary(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    return this.quality.summariseTestRun(ctx, projectId, itemId, body);
  }

  @Post('explain-checks')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  explainChecks(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    return this.quality.explainChecks(ctx, projectId, itemId, body);
  }
}
