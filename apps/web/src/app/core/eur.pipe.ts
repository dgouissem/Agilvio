import { Pipe, inject, type PipeTransform } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { localeOf } from './languages';

/**
 * Euro amounts in the reader's language, e.g. "12,50 €" in French. Uses the
 * browser's Intl, so no currency tables are added to the app bundle.
 */
@Pipe({ name: 'eur', pure: false })
export class EurPipe implements PipeTransform {
  private readonly transloco = inject(TranslocoService);

  transform(value: number | null | undefined, minDigits = 2, maxDigits = 2): string {
    if (value === null || value === undefined) return '';
    return new Intl.NumberFormat(localeOf(this.transloco.getActiveLang()), { style: 'currency', currency: 'EUR', minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits }).format(value);
  }
}
