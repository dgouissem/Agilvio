import { Component, computed, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoDirective } from '@jsverse/transloco';
import { ItemsApi, type JUnitMatch } from '../../core/items.api';
import type { DerivedOption } from '../../core/items.models';

type Row = Record<string, unknown>;

/**
 * Tools under a test run's results (stage 11): import the results of
 * automated cases from a JUnit XML report (US-1503), and raise a defect
 * from a failed case in one click (US-1502). Both change the form like
 * typing does, so autosave stores them.
 */
@Component({
  selector: 'app-qa-tools',
  imports: [MatButtonModule, TranslocoDirective],
  template: `
    <ng-container *transloco="let t; prefix: 'forms.qa_validation.tools'">
      <div class="qa-tools">
        <p>
          <button mat-stroked-button type="button" [disabled]="busy()" (click)="file.click()">{{ t('import') }}</button>
          <input #file type="file" accept=".xml,application/xml,text/xml" hidden (change)="read(file)" />
          @if (imported(); as r) {
            <span role="status">{{ t('imported', { cases: r.matched.length, tests: r.tests }) }}</span>
          }
          @if (failed()) {
            <span role="alert" class="warn">{{ t('importFailed') }}</span>
          }
        </p>
        @if (imported()?.unmatched?.length) {
          <details>
            <summary>{{ t('unmatched', { count: imported()!.unmatched.length }) }}</summary>
            <ul>
              @for (name of imported()!.unmatched.slice(0, 50); track $index) {
                <li>{{ name }}</li>
              }
            </ul>
          </details>
        }
        @if (failedWithoutDefect().length) {
          <div class="raise" role="group" [attr.aria-label]="t('raiseLabel')">
            <span>{{ t('raiseIntro') }}</span>
            @for (c of failedWithoutDefect(); track c) {
              <button mat-button type="button" (click)="raise(c)">{{ t('raise', { case: c }) }}</button>
            }
          </div>
        }
      </div>
    </ng-container>
  `,
  styles: `
    .qa-tools p { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 4px 0; }
    .raise { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
    .warn { color: var(--mat-sys-error); }
  `,
})
export class QaTools {
  private readonly items = inject(ItemsApi);
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  readonly results = input<unknown>();
  readonly defects = input<unknown>();
  /** The strategy's cases, to title a new defect. */
  readonly cases = input<DerivedOption[]>([]);
  readonly resultsChange = output<Row[]>();
  readonly defectsChange = output<Row[]>();

  protected readonly busy = signal(false);
  protected readonly imported = signal<JUnitMatch | null>(null);
  protected readonly failed = signal(false);

  private rows(v: unknown): Row[] {
    return Array.isArray(v) ? v.filter((r): r is Row => !!r && typeof r === 'object') : [];
  }

  /** Failed cases that no defect names yet (US-1502). */
  protected readonly failedWithoutDefect = computed(() => {
    const named = new Set(this.rows(this.defects()).map((d) => d['case']));
    const failed = this.rows(this.results())
      .filter((r) => r['result'] === 'failed' && typeof r['case'] === 'string' && !named.has(r['case']))
      .map((r) => r['case'] as string);
    return [...new Set(failed)];
  });

  protected async read(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      const match = await this.items.junit(this.projectId(), this.itemId(), await file.text());
      this.apply(match);
      this.imported.set(match);
    } catch {
      this.failed.set(true);
      this.imported.set(null);
    } finally {
      this.busy.set(false);
    }
  }

  /** Each matched case gets its result; a case with no row yet gets one at the end. */
  apply(match: JUnitMatch) {
    const rows = this.rows(this.results()).map((r) => ({ ...r }));
    for (const m of match.matched) {
      const row = rows.find((r) => r['case'] === m.case);
      if (row) row['result'] = m.result;
      else rows.push({ case: m.case, result: m.result });
    }
    if (match.matched.length) this.resultsChange.emit(rows);
  }

  /** A new open defect for the case; its number is given on save. */
  raise(caseId: string) {
    const label = this.cases().find((c) => c.value === caseId)?.label ?? caseId;
    this.defectsChange.emit([...this.rows(this.defects()), { title: label.slice(0, 300), case: caseId, severity: 'major', status: 'open' }]);
  }
}
