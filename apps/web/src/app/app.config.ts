import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  isDevMode,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  inject,
} from '@angular/core';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { provideTransloco } from '@jsverse/transloco';
import { OAuthStorage, provideOAuthClient } from 'angular-oauth2-oidc';
import { routes } from './app.routes';
import { apiInterceptor } from './core/api.interceptor';
import { INTERFACE_LANGUAGES, browserLanguage } from './core/languages';
import { AuthService } from './core/auth.service';
import { MemoryTokenStorage } from './core/memory-token-storage';
import { TranslocoHttpLoader } from './core/transloco-loader';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding(), withInMemoryScrolling({ anchorScrolling: 'enabled', scrollPositionRestoration: 'enabled' })),
    provideHttpClient(withInterceptors([apiInterceptor])),
    provideOAuthClient(),
    { provide: OAuthStorage, useClass: MemoryTokenStorage },
    provideTransloco({
      config: {
        availableLangs: [...INTERFACE_LANGUAGES],
        defaultLang: browserLanguage(),
        fallbackLang: 'en',
        reRenderOnLangChange: true,
        // Every offered file is complete (tested), so a page loads one language, not English as well.
        // fallbackLang still steps in when a file can't be loaded.
        missingHandler: { useFallbackTranslation: false, logMissingKey: isDevMode() },
        prodMode: !isDevMode(),
      },
      loader: TranslocoHttpLoader,
    }),
    provideAppInitializer(() => inject(AuthService).init()),
  ],
};
