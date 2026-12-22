import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { ADO_CLIENT, APP_CONFIG, SECRET_STORE, SYNC_HANDLERS } from '../tokens.js';
import { SyncJobsController } from './sync/sync-jobs.controller.js';
import { SyncJobsService } from './sync/sync-jobs.service.js';
import type { AppConfig } from '../config.js';
import { HttpAdoClient } from './azure-devops/ado-client.js';
import { FakeAdoClient } from './azure-devops/fake-ado-client.js';
import { AzureDevOpsController } from './azure-devops/azure-devops.controller.js';
import { AzureDevOpsService } from './azure-devops/azure-devops.service.js';
import { AdoReadBackService } from './azure-devops/read-back.service.js';
import { AdoSendService } from './azure-devops/send.service.js';
import type { SyncHandlers } from './sync/handlers.js';
import { ConfiguredSecretStore } from './secrets/secret-store.js';

/** Connections to the delivery tools (Epics 6 and 7). */
@Module({
  imports: [TenancyModule],
  controllers: [AzureDevOpsController, SyncJobsController],
  providers: [
    AzureDevOpsService,
    AdoSendService,
    AdoReadBackService,
    SyncJobsService,
    // What each kind of sync job does (linking runs in the request: US-610 checks the work item at once).
    {
      provide: SYNC_HANDLERS,
      inject: [AdoSendService, AdoReadBackService],
      useFactory: (send: AdoSendService, readBack: AdoReadBackService): SyncHandlers => ({
        push_item: (job) => send.push(job),
        pull_changes: (job) => readBack.pull(job),
      }),
    },
    { provide: SECRET_STORE, useClass: ConfiguredSecretStore },
    {
      provide: ADO_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.ADO_API === 'fake' ? new FakeAdoClient() : new HttpAdoClient(config)),
    },
  ],
  exports: [AzureDevOpsService, AdoSendService, AdoReadBackService, SyncJobsService],
})
export class IntegrationsModule {}
