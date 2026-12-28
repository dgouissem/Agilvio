import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { map } from 'rxjs';
import { INTERFACE_LANGUAGES, localeOf, type AppLanguage } from './languages';

export interface LanguageOption {
  code: AppLanguage;
  name: string;
}

/** Languages by their name in the reader's own, in their alphabetical order, for a menu. */
export function injectLanguageOptions(codes: readonly AppLanguage[] = INTERFACE_LANGUAGES): Signal<LanguageOption[]> {
  const transloco = inject(TranslocoService);
  return toSignal(
    transloco.selectTranslateObject<Record<string, string>>('languages').pipe(
      map((names) =>
        codes.map((code) => ({ code, name: names[code] ?? code })).sort((a, b) => a.name.localeCompare(b.name, localeOf(transloco.getActiveLang()))),
      ),
    ),
    { initialValue: [] },
  );
}
