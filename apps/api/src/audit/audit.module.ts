import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { AuditController } from './audit.controller.js';

@Module({ imports: [TenancyModule], controllers: [AuditController] })
export class AuditModule {}
