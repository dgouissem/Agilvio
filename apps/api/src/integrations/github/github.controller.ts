import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../auth/public.decorator.js';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { GitHubService } from './github.service.js';
import { GitHubPublishService } from './publish.service.js';

/** GitHub connection (US-701) and a project's repository and folder (US-702). */
@Controller()
export class GitHubController {
  constructor(
    private readonly github: GitHubService,
    private readonly publishing: GitHubPublishService,
  ) {}

  /**
   * US-701: where GitHub sends the browser back after the admin confirmed
   * who they are. No platform sign-in here (a full-page visit from GitHub):
   * the signed state names the company and person, and the code is checked
   * with GitHub before anything is saved. Then on to the Settings page.
   */
  @Public()
  @Get('github/callback')
  async callback(@Query() query: Record<string, string | undefined>, @Res() res: Response) {
    const pick = (v: unknown) => (typeof v === 'string' ? v : undefined);
    res.redirect(302, await this.github.callback({ code: pick(query.code), state: pick(query.state), error: pick(query.error) }));
  }

  @Get('tenant/github')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  connection(@Ctx() ctx: TenantContext) {
    return this.github.connection(ctx);
  }

  @Post('tenant/github/install')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  install() {
    return this.github.install();
  }

  @Post('tenant/github/authorize')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  authorize(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.github.authorize(ctx, body);
  }

  @Get('tenant/github/repositories')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  repositories(@Ctx() ctx: TenantContext) {
    return this.github.repositories(ctx);
  }

  @Put('tenant/github/repositories')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  chooseRepositories(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.github.chooseRepositories(ctx, body);
  }

  @Post('tenant/github/test')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  test(@Ctx() ctx: TenantContext) {
    return this.github.test(ctx);
  }

  @Delete('tenant/github')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  disconnect(@Ctx() ctx: TenantContext) {
    return this.github.disconnect(ctx);
  }

  /** Decision Q4: pull request (default) or direct commit, for the whole company. */
  @Put('tenant/github/publishing')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  setPublishMethod(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.publishing.setMethod(ctx, body);
  }

  /** US-706: the item's file on GitHub and its last publish. */
  @Get('projects/:id/items/:itemId/github')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'project', action: 'view' })
  forItem(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.publishing.forItem(ctx, projectId, itemId);
  }

  /** Publishes the approved items not on GitHub yet. */
  @Post('projects/:id/github/publish')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'project', action: 'administer' })
  publishAll(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.publishing.publishAll(ctx, projectId);
  }

  /** US-705: publishes the AI files again now. */
  @Post('projects/:id/github/prompts')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'project', action: 'administer' })
  publishPrompts(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.publishing.publishPromptsNow(ctx, projectId);
  }

  @Get('projects/:id/github')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'project', action: 'administer' })
  mapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.github.mapping(ctx, projectId);
  }

  @Put('projects/:id/github')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'project', action: 'administer' })
  saveMapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.github.saveMapping(ctx, projectId, body);
  }

  @Delete('projects/:id/github')
  @HttpCode(204)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'project', action: 'administer' })
  async removeMapping(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    await this.github.removeMapping(ctx, projectId);
  }
}
