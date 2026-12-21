import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { ProjectsService } from './projects.service.js';

@Controller('projects')
@UseGuards(TenantGuard, PermissionGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @NoPermissionNeeded('lists only the projects the caller is a member of (all for tenant admins)')
  list(@Ctx() ctx: TenantContext) {
    return this.projects.list(ctx);
  }

  @Post()
  @Requires({ on: 'tenant', action: 'administer' })
  create(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.projects.create(ctx, body);
  }

  @Get(':id')
  @Requires({ on: 'project', action: 'view' })
  get(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.get(ctx, id);
  }

  @Patch(':id')
  @Requires({ on: 'project', action: 'administer' })
  setSettings(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.projects.setSettings(ctx, id, body);
  }

  @Get(':id/members')
  @Requires({ on: 'project', action: 'view' })
  members(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.members(ctx, id);
  }

  @Put(':id/members/:userId')
  @Requires({ on: 'project', action: 'administer' })
  setMember(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
  ) {
    return this.projects.setMember(ctx, id, userId, body);
  }

  @Delete(':id/members/:userId')
  @HttpCode(204)
  @Requires({ on: 'project', action: 'administer' })
  async removeMember(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    await this.projects.removeMember(ctx, id, userId);
  }
}
