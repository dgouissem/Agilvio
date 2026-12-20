import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { PeopleService } from './people.service.js';

@Controller('tenant/people')
@UseGuards(TenantGuard, PermissionGuard)
export class PeopleController {
  constructor(private readonly people: PeopleService) {}

  @Get()
  @Requires({ on: 'tenant', action: 'administer' })
  list(@Ctx() ctx: TenantContext) {
    return this.people.list(ctx);
  }

  @Post('invitations')
  @Requires({ on: 'tenant', action: 'administer' })
  invite(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.people.invite(ctx, body);
  }

  @Post(':userId/invitation')
  @Requires({ on: 'tenant', action: 'administer' })
  resend(@Ctx() ctx: TenantContext, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.people.resend(ctx, userId);
  }

  @Put(':userId/status')
  @Requires({ on: 'tenant', action: 'administer' })
  setStatus(@Ctx() ctx: TenantContext, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    return this.people.setStatus(ctx, userId, body);
  }
}
