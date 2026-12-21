import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { AiService } from './ai.service.js';

/** AI set-up for tenant admins (US-503). */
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

  @Put('projects/:id/ai')
  @Requires({ on: 'tenant', action: 'administer' })
  setProject(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ai.setProjectSwitch(ctx, id, body);
  }
}
