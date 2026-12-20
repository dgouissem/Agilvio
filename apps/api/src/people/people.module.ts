import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { IDENTITY_PROVISIONER } from '../tokens.js';
import { KeycloakProvisioner } from './keycloak-provisioner.js';
import { PeopleController } from './people.controller.js';
import { PeopleService } from './people.service.js';

@Module({
  imports: [TenancyModule],
  controllers: [PeopleController],
  providers: [PeopleService, { provide: IDENTITY_PROVISIONER, useClass: KeycloakProvisioner }],
})
export class PeopleModule {}
