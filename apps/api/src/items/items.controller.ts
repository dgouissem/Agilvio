import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { CommentsService } from './comments.service.js';
import { ItemMovesService } from './item-moves.service.js';
import { ItemsService } from './items.service.js';
import { LinkChecksService } from './link-checks.service.js';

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
    private readonly comments: CommentsService,
    private readonly linkChecks: LinkChecksService,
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

  /** Choices that come from linked items (US-403 to US-405). */
  @Get(':itemId/options')
  @Requires({ on: 'project', action: 'view' })
  options(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.items.options(ctx, projectId, itemId);
  }

  /**
   * US-1503: the results a JUnit XML report gives for the test run's cases,
   * for the screen to fill in; nothing is saved here.
   */
  @Post(':itemId/junit')
  @HttpCode(200)
  @Requires({ on: 'project', action: 'view' })
  junit(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() xml: unknown) {
    return this.items.junitResults(ctx, projectId, itemId, xml);
  }

  /** Test cases of the project's other test strategies, to copy (US-1204). */
  @Get(':itemId/copyable-test-cases')
  @Requires({ on: 'project', action: 'view' })
  copyableTestCases(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.items.copyableTestCases(ctx, projectId, itemId);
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

  /** Comments on the item and its fields (US-215). */
  /** US-903: the last answer of each design link. */
  @Get(':itemId/link-checks')
  @Requires({ on: 'project', action: 'view' })
  listLinkChecks(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.linkChecks.list(ctx, projectId, itemId);
  }

  /** US-903: ask once whether a saved design link answers (editors only). */
  @Post(':itemId/link-checks')
  @Requires({ on: 'project', action: 'view' })
  checkLink(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.linkChecks.check(ctx, projectId, itemId, body);
  }

  @Get(':itemId/comments')
  @Requires({ on: 'project', action: 'view' })
  listComments(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.comments.list(ctx, projectId, itemId);
  }

  @Post(':itemId/comments')
  @Requires({ on: 'project', action: 'view' })
  addComment(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: unknown,
  ) {
    return this.comments.add(ctx, projectId, itemId, body);
  }

  @Post(':itemId/comments/:commentId/resolve')
  @Requires({ on: 'project', action: 'view' })
  resolveComment(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    return this.comments.setResolved(ctx, projectId, itemId, commentId, true);
  }

  @Post(':itemId/comments/:commentId/reopen')
  @Requires({ on: 'project', action: 'view' })
  reopenComment(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    return this.comments.setResolved(ctx, projectId, itemId, commentId, false);
  }

  /** Who is, or would be, asked to approve the current version (US-301). */
  @Get(':itemId/approvers')
  @Requires({ on: 'project', action: 'view' })
  approvers(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.moves.approvers(ctx, projectId, itemId);
  }
}
