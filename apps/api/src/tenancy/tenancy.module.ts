import { Module } from '@nestjs/common';
import { TenancyController } from './tenancy.controller.js';
import { TenantGuard } from './tenant.guard.js';

@Module({ controllers: [TenancyController], providers: [TenantGuard], exports: [TenantGuard] })
export class TenancyModule {}
