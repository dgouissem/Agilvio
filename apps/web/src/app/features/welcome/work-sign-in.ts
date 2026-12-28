import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import { AuthService } from '../../core/auth.service';
import { errorKey } from '../../core/projects.api';
import { SsoApi } from '../../core/sso.api';

/**
 * "Sign in with your work account" (US-107): the email's domain tells which
 * company's Microsoft sign-in to open. Unknown domains use the normal sign-in.
 */
@Component({
  selector: 'app-work-sign-in',
  imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  template: `
    <form *transloco="let t" class="work" [formGroup]="form" (ngSubmit)="go()">
      <h2>{{ t('welcome.workTitle') }}</h2>
      <mat-form-field>
        <mat-label>{{ t('welcome.workEmail') }}</mat-label>
        <input matInput formControlName="email" type="email" autocomplete="email" required />
      </mat-form-field>
      @if (message(); as key) {
        <p role="alert">{{ t(key) }}</p>
      }
      <div>
        <button mat-stroked-button type="submit" [disabled]="busy()">{{ t('welcome.workContinue') }}</button>
      </div>
    </form>
  `,
  styles: `
    .work { display: flex; flex-direction: column; gap: 8px; max-width: 360px; margin: 40px auto 0; text-align: start; }
    h2 { font-size: 16px; margin: 0; }
  `,
})
export class WorkSignIn {
  private readonly auth = inject(AuthService);
  private readonly sso = inject(SsoApi);
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
  });

  protected async go() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    this.message.set(null);
    try {
      const { alias } = await this.sso.discover(this.form.getRawValue().email);
      if (alias) {
        this.auth.loginWith(alias);
        return;
      }
      this.message.set('welcome.workUnknown');
    } catch (e) {
      this.message.set(errorKey(e));
    }
    this.busy.set(false);
  }
}
