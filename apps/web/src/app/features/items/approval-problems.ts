import { Component, input } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ApprovalProblem } from '../../core/approvals.api';

/** Plain sentences for steps nobody can approve, and who to ask (US-305). */
@Component({
  selector: 'app-approval-problems',
  imports: [TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <ul class="problems">
        @for (p of problems(); track p.position) {
          <li>
            {{
              t('approvals.problems.' + p.reason + (p.role ? '' : 'Person'), {
                role: p.role ? t('roles.' + p.role + '.name') : '',
                needed: p.needed ?? 0,
                found: p.found ?? 0,
              })
            }}
          </li>
        }
      </ul>
      @if (askNames(); as names) {
        <p class="ask">{{ names.length ? t('approvals.ask', { names: names.join(', ') }) : t('approvals.askAdmin') }}</p>
      }
    </ng-container>
  `,
  styles: `
    .problems { margin: 4px 0; padding-inline-start: 20px; }
    .ask { margin: 4px 0 0; font-weight: 500; }
  `,
})
export class ApprovalProblems {
  readonly problems = input.required<ApprovalProblem[]>();
  /** Null hides the "who to ask" line. */
  readonly askNames = input<string[] | null>(null);
}
