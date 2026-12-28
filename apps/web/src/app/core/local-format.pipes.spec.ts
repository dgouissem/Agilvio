import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { LocalDatePipe, LocalNumberPipe } from './local-format.pipes';

describe('local formats', () => {
  let lang = 'en';
  beforeEach(() => TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: { getActiveLang: () => lang } }] }));

  // Intl puts narrow or non-breaking spaces between groups.
  const plain = (text: string | null) => text?.replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200e\u200f]/g, '');

  it.each([
    ['en', '28 December 2026', '12,500'],
    ['en_US', 'December 28, 2026', '12,500'],
    ['fr', '28 décembre 2026', '12 500'],
    ['de', '28. Dezember 2026', '12.500'],
    ['ja', '2026年12月28日', '12,500'],
    ['ar', '28 ديسمبر 2026', '12,500'],
  ])('writes dates and numbers as %s does', (language, date, number) => {
    lang = language;
    TestBed.runInInjectionContext(() => {
      expect(plain(new LocalDatePipe().transform('2026-12-28T12:00:00Z', 'longDate'))).toBe(date);
      expect(plain(new LocalNumberPipe().transform(12500))).toBe(number);
    });
  });

  it('follows a language switch, and shows nothing for no date', () => {
    TestBed.runInInjectionContext(() => {
      const pipe = new LocalDatePipe();
      lang = 'en';
      expect(pipe.transform('2026-12-28T12:00:00Z')).toBe('28 Dec 2026');
      lang = 'en_US';
      expect(pipe.transform('2026-12-28T12:00:00Z')).toBe('Dec 28, 2026');
      expect(pipe.transform(null)).toBeNull();
      expect(pipe.transform('not a date')).toBeNull();
    });
  });
});
