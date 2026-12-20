import { Module } from '@nestjs/common';
import { KeycloakProvisioner } from '../people/keycloak-provisioner.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { IDENTITY_PROVISIONER } from '../tokens.js';
import { SsoController } from './sso.controller.js';
import { SsoService } from './sso.service.js';

@Module({
  imports: [TenancyModule],
  controllers: [SsoController],
  providers: [SsoService, { provide: IDENTITY_PROVISIONER, useClass: KeycloakProvisioner }],
})
export class SsoModule {}
