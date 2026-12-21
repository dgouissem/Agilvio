import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { AiService } from './ai.service.js';

/** AI set-up for tenant admins (US-503), the monthly limit (US-519) and the usage report (US-517). */
@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get('tenant/ai')
  @Requires({ on: 'tenant', action: 'administer' })
  status(@Ctx() ctx: TenantContext) {
    return this.ai.status(ctx);
  }

  @Put('tenant/ai')
  @Requires({ on: 'tenant', action: 'administer' })
  setCompany(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.ai.setCompanySwitch(ctx, body);
  }

  @Post('tenant/ai/test')
  @HttpCode(200)
  @Requires({ on: 'tenant', action: 'administer' })
  async test(@Ctx() ctx: TenantContext) {
    const r = await this.ai.testConnection(ctx);
    return { requestId: r.requestId, ok: r.finish === 'done' && r.text.trim().length > 0, provider: r.provider, model: r.model };
  }

  @Put('tenant/ai/limit')
  @Requires({ on: 'tenant', action: 'administer' })
  setLimit(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.ai.setLimit(ctx, body);
  }

  @Get('tenant/ai/report')
  @Requires({ on: 'tenant', action: 'administer' })
  report(@Ctx() ctx: TenantContext, @Query('month') month?: string) {
    return this.ai.report(ctx, month);
  }

  @Get('tenant/ai/usage')
  @NoPermissionNeeded("the company's AI budget state (spent, limit, warning, paused), shown to its members where AI is offered")
  usage(@Ctx() ctx: TenantContext) {
    return this.ai.usageFor(ctx);
  }

  @Put('projects/:id/ai')
  @Requires({ on: 'tenant', action: 'administer' })
  setProject(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ai.setProjectSwitch(ctx, id, body);
  }
}
