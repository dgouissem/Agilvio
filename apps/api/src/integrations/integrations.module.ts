import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { ADO_CLIENT, APP_CONFIG, GITHUB_CLIENT, JIRA_CLIENT, SECRET_STORE, SYNC_HANDLERS, TOOL_CONNECTORS } from '../tokens.js';
import { SyncJobsController } from './sync/sync-jobs.controller.js';
import { SyncJobsService } from './sync/sync-jobs.service.js';
import type { AppConfig } from '../config.js';
import { HttpAdoClient } from './azure-devops/ado-client.js';
import { FakeAdoClient } from './azure-devops/fake-ado-client.js';
import { AzureDevOpsController } from './azure-devops/azure-devops.controller.js';
import { AzureDevOpsService } from './azure-devops/azure-devops.service.js';
import { AzureDevOpsConnector } from './azure-devops/connector.js';
import { JiraConnector } from './jira/connector.js';
import { FakeJiraClient } from './jira/fake-jira-client.js';
import { JiraClient } from './jira/jira-client.js';
import { JiraController } from './jira/jira.controller.js';
import { JiraService } from './jira/jira.service.js';
import { ToolConnectors } from './project-tools/connectors.js';
import { ToolDefectsService } from './project-tools/defects.service.js';
import { ToolMappingService } from './project-tools/mapping.service.js';
import { ToolReadBackService } from './project-tools/read-back.service.js';
import { ToolReleaseTagsService } from './project-tools/release-tags.service.js';
import { ToolSendService } from './project-tools/send.service.js';
import { ToolTasksService } from './project-tools/tasks.service.js';
import { TicketsController } from './project-tools/tickets.controller.js';
import { ProjectToolsController } from './project-tools/project-tools.controller.js';
import { ProjectToolsService } from './project-tools/project-tools.service.js';
import type { ToolConnector } from './project-tools/connector.js';
import type { SyncHandlers } from './sync/handlers.js';
import { ConfiguredSecretStore } from './secrets/secret-store.js';
import { FakeGitHubClient } from './github/fake-github-client.js';
import { GitHubController } from './github/github.controller.js';
import { HttpGitHubClient } from './github/github-client.js';
import { GitHubService } from './github/github.service.js';
import { GitHubIssuesService } from './github/issues.service.js';
import { GitHubIssuesConnector } from './github/connector.js';
import { GitHubPublishService } from './github/publish.service.js';
import { CodeLinksService } from './github/code-links.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { ListsService } from '../forms/lists.service.js';

/** Connections to the delivery tools (Epics 6 and 7). */
@Module({
  imports: [TenancyModule],
  controllers: [ProjectToolsController, TicketsController, AzureDevOpsController, JiraController, SyncJobsController, GitHubController],
  providers: [
    ProjectToolsService,
    AzureDevOpsService,
    AzureDevOpsConnector,
    JiraService,
    JiraConnector,
    // A new project tool is one more connector here (F18.2).
    { provide: TOOL_CONNECTORS, inject: [AzureDevOpsConnector, JiraConnector, GitHubIssuesConnector], useFactory: (...connectors: ToolConnector[]) => connectors },
    ToolConnectors,
    ToolMappingService,
    ToolSendService,
    ToolTasksService,
    ToolDefectsService,
    ToolReleaseTagsService,
    ToolReadBackService,
    SyncJobsService,
    GitHubService,
    GitHubIssuesService,
    GitHubIssuesConnector,
    GitHubPublishService,
    CodeLinksService,
    // The release 1 export layout, for published files (US-703).
    ExportsService,
    ListsService,
    // What each kind of sync job does (linking runs in the request: US-610 checks the work item at once).
    {
      provide: SYNC_HANDLERS,
      inject: [ToolSendService, ToolReadBackService, GitHubPublishService, CodeLinksService, ToolTasksService, ToolDefectsService, ToolReleaseTagsService],
      useFactory: (send: ToolSendService, readBack: ToolReadBackService, github: GitHubPublishService, code: CodeLinksService, tasks: ToolTasksService, defects: ToolDefectsService, releases: ToolReleaseTagsService): SyncHandlers => ({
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
      provide: JIRA_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.JIRA_API === 'fake' ? new FakeJiraClient() : new JiraClient(config)),
    },
    {
      provide: GITHUB_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.GITHUB_API === 'fake' ? new FakeGitHubClient(config.WEB_ORIGIN).seedDemo() : new HttpGitHubClient(config)),
    },
  ],
  exports: [AzureDevOpsService, ToolConnectors, ToolMappingService, ToolSendService, ToolTasksService, ToolDefectsService, ToolReadBackService, SyncJobsService, GitHubService, GitHubPublishService, CodeLinksService],
})
export class IntegrationsModule {}
