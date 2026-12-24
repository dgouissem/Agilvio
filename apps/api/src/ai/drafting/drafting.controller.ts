import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { AiDraftingService } from './drafting.service.js';

/**
 * Drafting help (F5.2). The guard checks the project; the service checks
 * the stage: explaining needs view, drafting and improving need the right
 * to edit the item (owner or contributor, version still open).
 */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class AiDraftingController {
  constructor(private readonly drafting: AiDraftingService) {}

  @Get('tenant/ai/style')
  @Requires({ on: 'tenant', action: 'administer' })
  style(@Ctx() ctx: TenantContext) {
    return this.drafting.style(ctx);
  }

  @Put('tenant/ai/style')
  @Requires({ on: 'tenant', action: 'administer' })
  setStyle(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.drafting.setStyle(ctx, body);
  }

  @Get('projects/:id/ai')
  @Requires({ on: 'project', action: 'view' })
  availability(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.drafting.availability(ctx, projectId);
  }

  @Post('projects/:id/ai/explain')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  explain(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.drafting.explain(ctx, projectId, body);
  }

  @Post('projects/:id/items/:itemId/ai/draft')
  @Requires({ on: 'project', action: 'view' })
  draft(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.drafting.draft(ctx, projectId, itemId, body);
  }

  @Post('projects/:id/items/:itemId/ai/improve')
  @Requires({ on: 'project', action: 'view' })
  improve(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.drafting.improve(ctx, projectId, itemId, body);
  }

  /** US-1309: test cases proposed from the acceptance criteria of the Feature's approved stories. */
  @Post('projects/:id/items/:itemId/ai/test-cases')
  @Requires({ on: 'project', action: 'view' })
  testCases(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.drafting.proposeTestCases(ctx, projectId, itemId, body);
  }

  /** US-515: anyone who may read the item can ask for a translation. */
  @Post('projects/:id/items/:itemId/ai/translate')
  @Requires({ on: 'project', action: 'view' })
  translate(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.drafting.translate(ctx, projectId, itemId, body);
  }

  @Get('projects/:id/items/:itemId/ai/suggestions')
  @Requires({ on: 'project', action: 'view' })
  suggestions(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.drafting.openSuggestions(ctx, projectId, itemId);
  }

  @Post('projects/:id/items/:itemId/ai/suggestions/:suggestionId/decision')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  decide(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('suggestionId', ParseUUIDPipe) suggestionId: string,
    @Body() body: unknown,
  ) {
    return this.drafting.decide(ctx, projectId, itemId, suggestionId, body);
  }
}
