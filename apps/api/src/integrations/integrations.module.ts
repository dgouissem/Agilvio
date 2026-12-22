import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { ADO_CLIENT, APP_CONFIG, SECRET_STORE } from '../tokens.js';
import type { AppConfig } from '../config.js';
import { HttpAdoClient } from './azure-devops/ado-client.js';
import { FakeAdoClient } from './azure-devops/fake-ado-client.js';
import { AzureDevOpsController } from './azure-devops/azure-devops.controller.js';
import { AzureDevOpsService } from './azure-devops/azure-devops.service.js';
import { ConfiguredSecretStore } from './secrets/secret-store.js';

/** Connections to the delivery tools (Epics 6 and 7). */
@Module({
  imports: [TenancyModule],
  controllers: [AzureDevOpsController],
  providers: [
    AzureDevOpsService,
    { provide: SECRET_STORE, useClass: ConfiguredSecretStore },
    {
      provide: ADO_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.ADO_API === 'fake' ? new FakeAdoClient() : new HttpAdoClient(config)),
    },
  ],
  exports: [AzureDevOpsService],
})
export class IntegrationsModule {}
