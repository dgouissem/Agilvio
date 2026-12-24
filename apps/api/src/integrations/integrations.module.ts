import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { ADO_CLIENT, APP_CONFIG, GITHUB_CLIENT, SECRET_STORE, SYNC_HANDLERS } from '../tokens.js';
import { SyncJobsController } from './sync/sync-jobs.controller.js';
import { SyncJobsService } from './sync/sync-jobs.service.js';
import type { AppConfig } from '../config.js';
import { HttpAdoClient } from './azure-devops/ado-client.js';
import { FakeAdoClient } from './azure-devops/fake-ado-client.js';
import { AzureDevOpsController } from './azure-devops/azure-devops.controller.js';
import { AzureDevOpsService } from './azure-devops/azure-devops.service.js';
import { AdoReadBackService } from './azure-devops/read-back.service.js';
import { AdoSendService } from './azure-devops/send.service.js';
import { AdoTasksService } from './azure-devops/tasks.service.js';
import { AdoDefectsService } from './azure-devops/defects.service.js';
import { AdoReleaseTagsService } from './azure-devops/release-tags.service.js';
import { ProjectToolsController } from './project-tools/project-tools.controller.js';
import { ProjectToolsService } from './project-tools/project-tools.service.js';
import type { SyncHandlers } from './sync/handlers.js';
import { ConfiguredSecretStore } from './secrets/secret-store.js';
import { FakeGitHubClient } from './github/fake-github-client.js';
import { GitHubController } from './github/github.controller.js';
import { HttpGitHubClient } from './github/github-client.js';
import { GitHubService } from './github/github.service.js';
import { GitHubPublishService } from './github/publish.service.js';
import { CodeLinksService } from './github/code-links.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { ListsService } from '../forms/lists.service.js';

/** Connections to the delivery tools (Epics 6 and 7). */
@Module({
  imports: [TenancyModule],
  controllers: [ProjectToolsController, AzureDevOpsController, SyncJobsController, GitHubController],
  providers: [
    ProjectToolsService,
    AzureDevOpsService,
    AdoSendService,
    AdoTasksService,
    AdoDefectsService,
    AdoReleaseTagsService,
    AdoReadBackService,
    SyncJobsService,
    GitHubService,
    GitHubPublishService,
    CodeLinksService,
    // The release 1 export layout, for published files (US-703).
    ExportsService,
    ListsService,
    // What each kind of sync job does (linking runs in the request: US-610 checks the work item at once).
    {
      provide: SYNC_HANDLERS,
      inject: [AdoSendService, AdoReadBackService, GitHubPublishService, CodeLinksService, AdoTasksService, AdoDefectsService, AdoReleaseTagsService],
      useFactory: (send: AdoSendService, readBack: AdoReadBackService, github: GitHubPublishService, code: CodeLinksService, tasks: AdoTasksService, defects: AdoDefectsService, releases: AdoReleaseTagsService): SyncHandlers => ({
        push_item: (job) => send.push(job),
        push_tasks: (job) => tasks.push(job),
        push_defects: (job) => defects.push(job),
        tag_release: (job) => releases.tag(job),
        pull_changes: (job) => readBack.pull(job),
        publish_github: (job) => github.publish(job),
        publish_prompts: (job) => github.publishPrompts(job),
        scan_code: (job) => code.scanJob(job),
      }),
    },
    { provide: SECRET_STORE, useClass: ConfiguredSecretStore },
    {
      provide: ADO_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.ADO_API === 'fake' ? new FakeAdoClient() : new HttpAdoClient(config)),
    },
    {
      provide: GITHUB_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.GITHUB_API === 'fake' ? new FakeGitHubClient(config.WEB_ORIGIN).seedDemo() : new HttpGitHubClient(config)),
    },
  ],
  exports: [AzureDevOpsService, AdoSendService, AdoTasksService, AdoDefectsService, AdoReadBackService, SyncJobsService, GitHubService, GitHubPublishService, CodeLinksService],
})
export class IntegrationsModule {}
