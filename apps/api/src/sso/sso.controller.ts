import { Body, Controller, Delete, Get, HttpCode, Put, Query, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { SsoService } from './sso.service.js';

@Controller()
export class SsoController {
  constructor(private readonly sso: SsoService) {}

  @Get('tenant/sso')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  get(@Ctx() ctx: TenantContext) {
    return this.sso.get(ctx);
  }

  @Put('tenant/sso')
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  save(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.sso.save(ctx, body);
  }

  @Delete('tenant/sso')
  @HttpCode(204)
  @UseGuards(TenantGuard, PermissionGuard)
  @Requires({ on: 'tenant', action: 'administer' })
  async remove(@Ctx() ctx: TenantContext) {
    await this.sso.remove(ctx);
  }

  /**
   * Before sign-in: does this email's domain use a company's Microsoft
   * sign-in? Returns only the provider alias, never the company.
   */
  @Public()
  @Get('sso/discover')
  discover(@Query('email') email = '') {
    return this.sso.discover(email.slice(0, 254));
  }
}
