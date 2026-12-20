import { Component, inject } from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { MatListModule } from '@angular/material/list';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslocoDirective } from '@jsverse/transloco';
import { CompanyStore } from '../../core/company.store';

/**
 * Start page for the skeleton: the active company's projects. The project
 * dashboard of the sketches replaces it in Feature F4.2.
 */
@Component({
  selector: 'app-home',
  imports: [MatCardModule, MatListModule, MatProgressBarModule, TranslocoDirective],
  templateUrl: './home.html',
})
export class Home {
  protected readonly store = inject(CompanyStore);
}
