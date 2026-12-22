import { Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { AiApi, type AiStyle } from '../../core/ai.api';
import { errorKey } from '../../core/projects.api';

/** Tenant admin: the writing style AI drafts follow, with the company glossary (US-509). */
@Component({
  selector: 'app-ai-style-section',
  imports: [MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './ai-style-section.html',
  styleUrl: './admin.scss',
})
export class AiStyleSection {
  readonly saved = input.required<AiStyle>();
  private readonly api = inject(AiApi);

  protected readonly tones: AiStyle['tone'][] = ['plain', 'formal', 'friendly'];
  protected readonly details: AiStyle['detail'][] = ['brief', 'standard', 'detailed'];
  protected readonly tone = signal<AiStyle['tone']>('plain');
  protected readonly detail = signal<AiStyle['detail']>('standard');
  protected readonly glossary = signal<{ term: string; meaning: string; translation: string }[]>([]);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string } | null>(null);

  constructor() {
    effect(() => this.show(this.saved()));
  }

  protected addTerm() {
    this.glossary.update((g) => [...g, { term: '', meaning: '', translation: '' }]);
  }

  protected removeTerm(index: number) {
    this.glossary.update((g) => g.filter((_, i) => i !== index));
  }

  protected setTerm(index: number, part: 'term' | 'meaning' | 'translation', value: string) {
    this.glossary.update((g) => g.map((e, i) => (i === index ? { ...e, [part]: value } : e)));
  }

  protected async save() {
    const glossary = this.glossary()
      .map((e) => ({ term: e.term.trim(), meaning: e.meaning.trim(), translation: e.translation.trim() }))
      .filter((e) => e.term);
    if (new Set(glossary.map((e) => e.term.toLowerCase())).size !== glossary.length) {
      this.message.set({ kind: 'error', key: 'ai.style.duplicate' });
      return;
    }
    this.busy.set(true);
    this.message.set(null);
    try {
      this.show(await this.api.setStyle({ tone: this.tone(), detail: this.detail(), glossary }));
      this.message.set({ kind: 'ok', key: 'ai.style.saved' });
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }

  private show(style: AiStyle) {
    this.tone.set(style.tone);
    this.detail.set(style.detail);
    this.glossary.set(style.glossary.map((e) => ({ ...e, translation: e.translation ?? '' })));
  }
}
