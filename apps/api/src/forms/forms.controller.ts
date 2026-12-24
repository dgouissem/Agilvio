import { Body, Controller, Get, NotFoundException, Param, ParseIntPipe, Put, UseGuards } from '@nestjs/common';
import { PermissionGuard } from '../access/permission.guard.js';
import { NoPermissionNeeded, Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { CHOICE_LISTS } from './choices.js';
import { ListsService } from './lists.service.js';
import { allForms, formVersion } from './registry.js';

@Controller()
@UseGuards(TenantGuard, PermissionGuard)
export class FormsController {
  constructor(private readonly lists: ListsService) {}

  @Get('forms')
  @NoPermissionNeeded('form definitions are the same for every company and hold no company data')
  forms() {
    return { forms: allForms(), choiceLists: CHOICE_LISTS };
  }

  @Get('forms/:stage/:version')
  @NoPermissionNeeded('form definitions are the same for every company and hold no company data')
  form(@Param('stage') stage: string, @Param('version', ParseIntPipe) version: number) {
    const form = formVersion(stage, version);
    if (!form) throw new NotFoundException({ code: 'NOT_FOUND' });
    return form;
  }

  /** Any member: the forms show these lists. */
  @Get('tenant/lists')
  @NoPermissionNeeded('the active company was checked by TenantGuard; lists are shown on every form')
  getLists(@Ctx() ctx: TenantContext) {
    return this.lists.get(ctx);
  }

  /** Any member: the development plan form checks branch names against it. */
  @Get('tenant/branch-pattern')
  @NoPermissionNeeded('the active company was checked by TenantGuard; the pattern is shown on the development plan form')
  getBranchPattern(@Ctx() ctx: TenantContext) {
    return this.lists.getBranchPattern(ctx);
  }

  @Put('tenant/branch-pattern')
  @Requires({ on: 'tenant', action: 'administer' })
  saveBranchPattern(@Ctx() ctx: TenantContext, @Body() body: unknown) {
    return this.lists.saveBranchPattern(ctx, body);
  }

  @Put('tenant/lists/:key')
  @Requires({ on: 'tenant', action: 'administer' })
  saveList(@Ctx() ctx: TenantContext, @Param('key') key: string, @Body() body: unknown) {
    return this.lists.save(ctx, key, body);
  }
}
