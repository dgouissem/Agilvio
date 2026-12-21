import { Pipe, type PipeTransform } from '@angular/core';

/**
 * Euro amounts in the reader's language, e.g. "12,50 €" in French. Uses the
 * browser's Intl, so no currency tables are added to the app bundle.
 */
@Pipe({ name: 'eur' })
export class EurPipe implements PipeTransform {
  transform(value: number | null | undefined, lang: string, minDigits = 2, maxDigits = 2): string {
    if (value === null || value === undefined) return '';
    return new Intl.NumberFormat(lang, { style: 'currency', currency: 'EUR', minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits }).format(value);
  }
}
