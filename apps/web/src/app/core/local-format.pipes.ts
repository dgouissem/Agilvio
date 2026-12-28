import { Pipe, inject, type PipeTransform } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { localeOf } from './languages';

const DATE_STYLES = {
  short: { dateStyle: 'short', timeStyle: 'short' },
  medium: { dateStyle: 'medium', timeStyle: 'short' },
  shortTime: { timeStyle: 'short' },
  mediumDate: { dateStyle: 'medium' },
  longDate: { dateStyle: 'long' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/**
 * Dates and times as the reader's language writes them: 28/12/2026 in the
 * UK, 12/28/2026 in the US, 28.12.2026 in Germany. Replaces Angular's date
 * pipe, which needs a locale file per language in the bundle; the browser
 * already has them all. Not pure, so that it follows a language switch.
 */
@Pipe({ name: 'date', pure: false })
export class LocalDatePipe implements PipeTransform {
  private readonly transloco = inject(TranslocoService);
  private last: { key: string; text: string } | null = null;

  transform(value: string | number | Date | null | undefined, style: keyof typeof DATE_STYLES = 'mediumDate'): string | null {
    if (value === null || value === undefined || value === '') return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const lang = this.transloco.getActiveLang();
    const key = `${lang} ${style} ${date.getTime()}`;
    if (this.last?.key !== key) this.last = { key, text: new Intl.DateTimeFormat(localeOf(lang), DATE_STYLES[style]).format(date) };
    return this.last.text;
  }
}

/** Whole numbers as the reader's language groups them: 12,500 or 12 500. */
@Pipe({ name: 'number', pure: false })
export class LocalNumberPipe implements PipeTransform {
  private readonly transloco = inject(TranslocoService);

  transform(value: number | null | undefined): string {
    return value === null || value === undefined ? '' : new Intl.NumberFormat(localeOf(this.transloco.getActiveLang()), { maximumFractionDigits: 0 }).format(value);
  }
}
