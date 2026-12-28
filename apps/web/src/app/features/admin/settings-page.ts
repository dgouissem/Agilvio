import { Component, effect, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { injectLanguageOptions } from '../../core/language-options';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';
import { AiSection } from './ai-section';
import { HandoffSection } from './handoff-section';
import { AzureDevOpsSection } from './azure-devops-section';
import { ProjectToolsSection } from './project-tools-section';
import { GitHubIssuesSection } from './github-issues-section';
import { GitHubSection } from './github-section';
import { JiraSection } from './jira-section';
import { ListsSection } from './lists-section';
import { SsoSection } from './sso-section';
import type { AppLanguage } from '../../core/languages';

/** Tenant admin: product name, logo and default language (US-114), Microsoft sign-in (US-107) and AI help (US-503). */
@Component({
  selector: 'app-settings-page',
  imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective, ListsSection, SsoSection, AiSection, HandoffSection, AzureDevOpsSection, ProjectToolsSection, JiraSection, GitHubSection, GitHubIssuesSection],
  templateUrl: './settings-page.html',
  styleUrl: './admin.scss',
})
export class SettingsPage {
  protected readonly store = inject(CompanyStore);
  protected readonly languages = injectLanguageOptions();
  protected readonly message = signal<{ kind: 'saved' | 'error'; key: string } | null>(null);
  protected readonly saving = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    productName: ['', [Validators.required, Validators.maxLength(100)]],
    logoUrl: ['', [Validators.pattern(/^https:\/\/\S+$/), Validators.maxLength(500)]],
    defaultLanguage: ['en' as AppLanguage, Validators.required],
  });

  constructor() {
    effect(() => {
      const settings = this.store.activeCompany()?.settings;
      if (settings && this.form.pristine) {
        this.form.reset({
          productName: settings.productName,
          logoUrl: settings.logoUrl ?? '',
          defaultLanguage: settings.defaultLanguage,
        });
      }
    });
  }

  protected async save() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const value = this.form.getRawValue();
    this.saving.set(true);
    this.message.set(null);
    try {
      await this.store.saveSettings({ ...value, logoUrl: value.logoUrl.trim() || null });
      this.form.markAsPristine();
      this.message.set({ kind: 'saved', key: 'settings.saved' });
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.saving.set(false);
    }
  }
}
