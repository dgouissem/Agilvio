import { Component, inject, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import { errorKey } from '../../core/projects.api';
import { SsoApi, type SsoState } from '../../core/sso.api';

const GUID = /^[A-Za-z0-9.-]{3,100}$/;

/** Tenant admin: connect the company's Microsoft Entra ID (US-107). */
@Component({
  selector: 'app-sso-section',
  imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  templateUrl: './sso-section.html',
  styleUrl: './admin.scss',
})
export class SsoSection implements OnInit {
  private readonly api = inject(SsoApi);
  protected readonly state = signal<SsoState | null>(null);
  protected readonly message = signal<{ kind: 'saved' | 'error'; key: string; params?: object } | null>(null);
  protected readonly busy = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    directoryId: ['', [Validators.required, Validators.pattern(GUID)]],
    clientId: ['', [Validators.required, Validators.pattern(GUID)]],
    clientSecret: ['', [Validators.minLength(8), Validators.maxLength(500)]],
    domains: ['', Validators.required],
  });

  async ngOnInit() {
    try {
      this.show(await this.api.get());
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  protected async save() {
    const connected = Boolean(this.state()?.connection);
    const value = this.form.getRawValue();
    if (this.form.invalid || (!connected && !value.clientSecret)) {
      this.form.markAllAsTouched();
      if (!connected && !value.clientSecret) this.form.controls.clientSecret.setErrors({ required: true });
      return;
    }
    await this.run(async () => {
      const domains = value.domains.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter(Boolean);
      this.show(
        await this.api.save({
          directoryId: value.directoryId.trim(),
          clientId: value.clientId.trim(),
          clientSecret: value.clientSecret || undefined,
          domains,
        }),
      );
      this.message.set({ kind: 'saved', key: 'sso.saved' });
    });
  }

  protected async remove() {
    await this.run(async () => {
      await this.api.remove();
      this.show(await this.api.get());
      this.message.set({ kind: 'saved', key: 'sso.removed' });
    });
  }

  private async run(work: () => Promise<void>) {
    this.busy.set(true);
    this.message.set(null);
    try {
      await work();
    } catch (e) {
      const domain = (e as { error?: { domain?: string } }).error?.domain;
      this.message.set({ kind: 'error', key: errorKey(e), params: { domain: domain ?? '' } });
    } finally {
      this.busy.set(false);
    }
  }

  private show(state: SsoState) {
    this.state.set(state);
    const c = state.connection;
    this.form.reset({
      directoryId: c?.directoryId ?? '',
      clientId: c?.clientId ?? '',
      clientSecret: '',
      domains: c?.domains.join(', ') ?? '',
    });
  }
}
