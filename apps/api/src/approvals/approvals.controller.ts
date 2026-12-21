import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ApprovalsService } from './approvals.service.js';
import { RulesEditorService } from './rules-editor.service.js';

@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class ApprovalsController {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly editor: RulesEditorService,
  ) {}

  /** The company's approval rules in force: tenant admins and project admins. */
  @Get('approval-rules')
  @Requires({ on: 'tenant', action: 'view_people' })
  current(@Ctx() ctx: TenantContext) {
    return this.approvals.current(ctx);
  }

  /** Stages this project can't get approved, e.g. no Solution Architect. */
  @Get('projects/:id/approval-check')
  @Requires({ on: 'project', action: 'view' })
  projectCheck(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.approvals.projectCheck(ctx, projectId);
  }

  /** The draft being edited, or null (F3.2). */
  @Get('approval-rules/draft')
  @Requires({ on: 'tenant', action: 'administer' })
  draft(@Ctx() ctx: TenantContext) {
    return this.editor.draft(ctx);
  }

  @Post('approval-rules/draft')
  @Requires({ on: 'tenant', action: 'administer' })
  startDraft(@Ctx() ctx: TenantContext) {
    return this.editor.startDraft(ctx);
  }

  @Delete('approval-rules/draft')
  @HttpCode(204)
  @Requires({ on: 'tenant', action: 'administer' })
  discard(@Ctx() ctx: TenantContext) {
    return this.editor.discard(ctx);
  }

  /** US-307: replace one stage's steps and settings in the draft. */
  @Put('approval-rules/draft/stages/:stage')
  @Requires({ on: 'tenant', action: 'administer' })
  saveStage(@Ctx() ctx: TenantContext, @Param('stage') stage: string, @Body() body: unknown) {
    return this.editor.saveStage(ctx, stage, body);
  }

  /** US-310: put one stage back to the default template, in the draft. */
  @Post('approval-rules/draft/stages/:stage/reset')
  @Requires({ on: 'tenant', action: 'administer' })
  resetStage(@Ctx() ctx: TenantContext, @Param('stage') stage: string) {
    return this.editor.resetStage(ctx, stage);
  }

  /** US-309: publish the draft with a note. */
  @Post('approval-rules/draft/publish')
  @Requires({ on: 'tenant', action: 'administer' })
  publish(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.editor.publish(ctx, body);
  }

  /** US-308: who would be asked on a project if this person wrote the item. */
  @Post('approval-rules/try')
  @HttpCode(200)
  @Requires({ on: 'tenant', action: 'administer' })
  tryRules(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.editor.tryRules(ctx, body);
  }

  /** US-309: every published version and what changed. */
  @Get('approval-rules/history')
  @Requires({ on: 'tenant', action: 'view_people' })
  history(@Ctx() ctx: TenantContext) {
    return this.editor.history(ctx);
  }

  @Get('approval-rules/versions/:version')
  @Requires({ on: 'tenant', action: 'view_people' })
  version(@Ctx() ctx: TenantContext, @Param('version', ParseIntPipe) version: number) {
    return this.editor.version(ctx, version);
  }
}
