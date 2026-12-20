import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./features/home/home').then((m) => m.Home) },
  {
    path: 'projects/:id',
    loadComponent: () => import('./features/projects/project-page').then((m) => m.ProjectPage),
  },
  { path: '**', redirectTo: '' },
];
