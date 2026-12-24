import { Body, Controller, Delete, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../../access/permission.guard.js';
import { Requires } from '../../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../../common/request-context.js';
import { TenantGuard } from '../../tenancy/tenant.guard.js';
import { AzureDevOpsService } from './azure-devops.service.js';

/** The company's Azure DevOps connection (US-601). */
@Controller('tenant/azure-devops')
@UseGuards(TenantGuard, PermissionGuard)
export class AzureDevOpsController {
  constructor(private readonly ado: AzureDevOpsService) {}

  @Get()
  @Requires({ on: 'tenant', action: 'administer' })
  connection(@Ctx() ctx: TenantContext) {
    return this.ado.connection(ctx);
  }

  @Put()
  @Requires({ on: 'tenant', action: 'administer' })
  connect(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.ado.connect(ctx, body);
  }

  @Post('test')
  @HttpCode(200)
  @Requires({ on: 'tenant', action: 'administer' })
  test(@Ctx() ctx: TenantContext) {
    return this.ado.test(ctx);
  }

  @Delete()
  @Requires({ on: 'tenant', action: 'administer' })
  disconnect(@Ctx() ctx: TenantContext) {
    return this.ado.disconnect(ctx);
  }
}
