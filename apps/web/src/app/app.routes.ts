import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./features/home/home').then((m) => m.Home) },
  {
    path: 'projects/:id',
    loadComponent: () => import('./features/projects/project-page').then((m) => m.ProjectPage),
  },
  {
    path: 'projects/:id/items/:itemId/compare',
    loadComponent: () => import('./features/items/compare-page').then((m) => m.ComparePage),
  },
  {
    path: 'projects/:id/items/:itemId',
    loadComponent: () => import('./features/items/item-page').then((m) => m.ItemPage),
  },
  {
    path: 'projects/:id/project-tool',
    loadComponent: () => import('./features/projects/project-tool-page').then((m) => m.ProjectToolPage),
  },
  {
    path: 'projects/:id/project-tool/mapping',
    loadComponent: () => import('./features/projects/tool-mapping-page').then((m) => m.ToolMappingPage),
  },
  {
    path: 'projects/:id/project-tool/sync',
    loadComponent: () => import('./features/projects/sync-page').then((m) => m.SyncPage),
  },
  // Addresses from before other tools could be connected: bookmarks keep working.
  { path: 'projects/:id/azure-devops/sync', redirectTo: 'projects/:id/project-tool/sync' },
  { path: 'projects/:id/azure-devops', redirectTo: 'projects/:id/project-tool/mapping' },
  { path: 'my-work', loadComponent: () => import('./features/work/my-work-page').then((m) => m.MyWorkPage) },
  { path: 'search', loadComponent: () => import('./features/work/search-page').then((m) => m.SearchPage) },
  { path: 'help', loadComponent: () => import('./features/help/help-page').then((m) => m.HelpPage) },
  { path: 'settings/github/installed', loadComponent: () => import('./features/admin/github-installed-page').then((m) => m.GitHubInstalledPage) },
  {
    path: 'projects/:id/github',
    loadComponent: () => import('./features/projects/github-page').then((m) => m.GitHubPage),
  },
  { path: 'settings', loadComponent: () => import('./features/admin/settings-page').then((m) => m.SettingsPage) },
  { path: 'ai-usage', loadComponent: () => import('./features/admin/ai-usage-page').then((m) => m.AiUsagePage) },
  { path: 'people', loadComponent: () => import('./features/admin/people-page').then((m) => m.PeoplePage) },
  { path: 'approval-rules', loadComponent: () => import('./features/admin/approval-rules-page').then((m) => m.ApprovalRulesPage) },
  { path: 'notification-settings', loadComponent: () => import('./features/notification-settings/notification-settings-page').then((m) => m.NotificationSettingsPage) },
  { path: 'audit', loadComponent: () => import('./features/admin/audit-page').then((m) => m.AuditPage) },
  { path: '**', redirectTo: '' },
];
