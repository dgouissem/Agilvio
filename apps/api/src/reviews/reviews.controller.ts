import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ReviewsService } from './reviews.service.js';

/**
 * Reviews of an item (Epic 3, F3.3). The route checks project membership;
 * the service checks that the caller has an open request on the version, as
 * a role alone never allows a decision.
 */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('projects/:id/items/:itemId/reviews')
  @Requires({ on: 'project', action: 'view' })
  panel(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.reviews.panel(ctx, projectId, itemId);
  }

  /** US-311: approve, request changes or reject. */
  @Post('projects/:id/items/:itemId/decision')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  decide(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.reviews.decide(ctx, projectId, itemId, body);
  }

  /** US-313: invite a reviewer who comments but doesn't approve. */
  @Post('projects/:id/items/:itemId/reviewers')
  @Requires({ on: 'project', action: 'view' })
  invite(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.reviews.invite(ctx, projectId, itemId, body);
  }

  @Get('reviews/mine')
  @NoPermissionNeeded("returns only the caller's own review requests")
  mine(@Ctx() ctx: TenantContext) {
    return this.reviews.mine(ctx);
  }
}
