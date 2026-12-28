import { Directionality } from '@angular/cdk/bidi';
import { Component, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatToolbarModule } from '@angular/material/toolbar';
import { Title } from '@angular/platform-browser';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { AuthService } from '../core/auth.service';
import { directionOf, LANGUAGES, INTERFACE_LANGUAGES, localeOf, type AppLanguage } from '../core/languages';
import { CompanyStore } from '../core/company.store';
import { WorkSignIn } from '../features/welcome/work-sign-in';
import { NotificationBell } from './notification-bell';

/** Header with product name, active company, language and sign-out. */
@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, MatToolbarModule, MatButtonModule, MatSelectModule, MatFormFieldModule, TranslocoDirective, WorkSignIn, NotificationBell],
  templateUrl: './shell.html',
  styleUrl: './shell.scss',
})
export class Shell {
  protected readonly auth = inject(AuthService);
  protected readonly store = inject(CompanyStore);
  private readonly transloco = inject(TranslocoService);
  protected readonly languages = INTERFACE_LANGUAGES.map((code) => ({ code, ...LANGUAGES[code] }));
  protected readonly activeLang = toSignal(this.transloco.langChanges$);

  constructor() {
    const title = inject(Title);
    effect(() => title.setTitle(this.store.productName()));
    effect(() => {
      if (this.auth.signedIn() && !this.store.me()) void this.store.load();
    });
    effect(() => {
      const preferred = this.store.me()?.user.preferredLanguage ?? this.store.activeCompany()?.settings?.defaultLanguage;
      if (preferred) this.transloco.setActiveLang(preferred);
    });
    // The page says its language: screen readers, hyphenation and the right Chinese or Japanese letter shapes need it.
    // Arabic is read from right to left: menus and dialogs follow through Directionality.
    const directionality = inject(Directionality);
    effect(() => {
      const lang = this.activeLang() ?? 'en';
      const dir = directionOf(lang);
      document.documentElement.lang = localeOf(lang);
      document.documentElement.dir = dir;
      if (untracked(directionality.valueSignal) !== dir) {
        directionality.valueSignal.set(dir);
        directionality.change.emit(dir);
      }
    });
  }

  protected setLanguage(lang: AppLanguage) {
    // Switches without reloading the page (US-113).
    this.transloco.setActiveLang(lang);
    if (this.auth.signedIn()) void this.store.savePreferredLanguage(lang).catch(() => undefined);
  }

  protected switchCompany(tenantId: string) {
    void this.store.switchTo(tenantId);
  }
}
