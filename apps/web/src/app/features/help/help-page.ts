import { Component } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { PROJECT_ROLES } from '../../core/api.models';
import { StageGuide } from './stage-guide';

/** Knowledge centre basics (US-418): stage guides, statuses, roles and common questions, in English and French. */
@Component({
  selector: 'app-help-page',
  imports: [StageGuide, TranslocoDirective],
  templateUrl: './help-page.html',
  styleUrl: './help-page.scss',
})
export class HelpPage {
  protected readonly stages = ['business_request', 'epic', 'feature', 'functional_spec', 'user_story', 'ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy', 'implementation', 'qa_validation', 'acceptance_release'];
  protected readonly statuses = ['draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'superseded'];
  protected readonly roles = PROJECT_ROLES;
  protected readonly faq = [1, 2, 3, 4, 5, 6];
  /** US-803: the AI assistant and the connected tools; US-2201: a guide for each project tool. */
  protected readonly tools = [
    { key: 'ai', points: [1, 2, 3, 4, 5] },
    { key: 'projectTool', points: [1, 2, 3, 4, 5, 6, 7] },
    { key: 'ado', points: [1, 2, 3, 4, 5, 6] },
    { key: 'jira', points: [1, 2, 3, 4, 5, 6] },
    { key: 'githubIssues', points: [1, 2, 3, 4, 5, 6] },
    { key: 'github', points: [1, 2, 3, 4, 5] },
  ] as const;
}
