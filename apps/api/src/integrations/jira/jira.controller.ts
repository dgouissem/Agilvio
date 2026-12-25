import { Body, Controller, Delete, Get, HttpCode, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Public } from '../../auth/public.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { JiraService } from './jira.service.js';

/** The company's Jira Cloud site (US-1901, US-1902). */
@Controller()
export class JiraController {
  constructor(private readonly jira: JiraService) {}

  /** Where Atlassian sends the browser back. It only passes the answer on to Company settings, where the signed-in admin finishes. */
  @Public()
  @Get('jira/callback')
  callback(@Query() query: Record<string, unknown>, @Res() res: Response) {
    const pick = (v: unknown) => (typeof v === 'string' && v.length <= 4000 ? v : undefined);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(302, this.jira.callback({ code: pick(query.code), state: pick(query.state), error: pick(query.error) }));
  }

  @Get('tenant/jira')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  connection(@Ctx() ctx: TenantContext) {
    return this.jira.connection(ctx);
  }

  @Post('tenant/jira/authorize')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  authorize(@Ctx() ctx: TenantContext) {
    return this.jira.authorize(ctx);
  }

  @Post('tenant/jira/finish')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  finish(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.jira.finish(ctx, body);
  }

  @Put('tenant/jira/site')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  chooseSite(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.jira.chooseSite(ctx, body);
  }

  @Post('tenant/jira/test')
  @HttpCode(200)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  test(@Ctx() ctx: TenantContext) {
    return this.jira.test(ctx);
  }

  @Delete('tenant/jira')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  disconnect(@Ctx() ctx: TenantContext) {
    return this.jira.disconnect(ctx);
  }
}
