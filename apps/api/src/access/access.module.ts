import { Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { PermissionGuard } from './permission.guard.js';
import { PermissionService } from './permission.service.js';

@Global()
@Module({
  providers: [PermissionService, PermissionGuard, AuditService],
  exports: [PermissionService, PermissionGuard, AuditService],
})
export class AccessModule {}
