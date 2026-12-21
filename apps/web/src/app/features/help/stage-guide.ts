import { Component, input } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';

/** The guide of one stage (US-418): what it is, who writes and approves it, tips, what comes next. */
@Component({
  selector: 'app-stage-guide',
  imports: [TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      @let g = 'forms.' + stage() + '.guide.';
      <dl class="guide">
        @for (part of parts; track part) {
          <dt>{{ t('help.' + part) }}</dt>
          <dd>{{ t(g + part) }}</dd>
        }
      </dl>
    </ng-container>
  `,
  styles: `
    .guide { margin: 0; display: grid; grid-template-columns: minmax(120px, max-content) 1fr; gap: 6px 16px; }
    dt { font-weight: 500; }
    dd { margin: 0; }
    @media (max-width: 600px) { .guide { grid-template-columns: 1fr; } dd { margin-bottom: 8px; } }
  `,
})
export class StageGuide {
  readonly stage = input.required<string>();
  protected readonly parts = ['purpose', 'writer', 'approver', 'tips', 'next'];
}
