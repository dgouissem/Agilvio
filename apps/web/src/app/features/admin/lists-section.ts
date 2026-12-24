import { Component, inject, OnInit, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { ItemsApi } from '../../core/items.api';
import type { TenantLists } from '../../core/items.models';
import { errorKey } from '../../core/projects.api';

/** Same rule as the API: letters, digits, / _ . - and the parts {code} and *. */
const VALID_PATTERN = /^(?:[A-Za-z0-9/_.-]|\*|\{code\}){1,100}$/;

/** A list being edited: label typed or, for untouched defaults, translated. */
interface Draft {
  key?: string;
  label: string;
}

/** Tenant admin: the company lists (US-204, US-1103) and the branch name pattern. */
@Component({
  selector: 'app-lists-section',
  imports: [MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  templateUrl: './lists-section.html',
  styleUrl: './admin.scss',
})
export class ListsSection implements OnInit {
  private readonly api = inject(ItemsApi);
  protected readonly keys = ['strategic_goals', 'definition_of_ready', 'definition_of_done', 'environments', 'go_live_checklist'] as const;
  protected readonly pattern = signal('');
  protected readonly patternMessage = signal<{ kind: 'saved' | 'error'; key: string } | null>(null);
  protected readonly drafts = signal<Record<string, Draft[]> | null>(null);
  protected readonly message = signal<{ list: string; kind: 'saved' | 'error'; key: string } | null>(null);
  protected readonly busy = signal(false);
  private readonly transloco = inject(TranslocoService);

  async ngOnInit() {
    try {
      const [lists, pattern] = await Promise.all([this.api.lists(), this.api.branchPattern()]);
      this.show(lists);
      this.pattern.set(pattern.pattern);
    } catch (e) {
      this.message.set({ list: '', kind: 'error', key: errorKey(e) });
    }
  }

  /** Untouched platform defaults show in the admin's language and are saved as shown. */
  protected labelOf(list: string, entry: Draft) {
    return entry.label || (entry.key ? this.transloco.translate(`lists.${list}.${entry.key}`) : '');
  }

  protected edit(list: string, index: number, label: string) {
    this.update(list, (entries) => entries.map((e, i) => (i === index ? { ...e, label } : e)));
  }

  protected add(list: string) {
    this.update(list, (entries) => [...entries, { label: '' }]);
  }

  protected remove(list: string, index: number) {
    this.update(list, (entries) => entries.filter((_, i) => i !== index));
  }

  protected moveUp(list: string, index: number) {
    if (index === 0) return;
    this.update(list, (entries) => {
      const next = [...entries];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next;
    });
  }

  protected async save(list: string) {
    const entries: Draft[] = (this.drafts()?.[list] ?? [])
      .map((e) => ({ key: e.key, label: this.labelOf(list, e).trim() }))
      .filter((e) => e.label);
    this.busy.set(true);
    this.message.set(null);
    try {
      this.show(await this.api.saveList(list, entries));
      this.message.set({ list, kind: 'saved', key: 'lists.saved' });
    } catch (e) {
      this.message.set({ list, kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }

  /** What a branch name looks like under the pattern, for US-0042 "Upload ID". */
  protected patternExample() {
    return this.pattern().replaceAll('{code}', 'US-0042').replaceAll('*', 'upload-id');
  }

  protected editPattern(value: string) {
    this.pattern.set(value);
    this.patternMessage.set(null);
  }

  protected async savePattern() {
    const pattern = this.pattern().trim();
    if (!VALID_PATTERN.test(pattern)) {
      this.patternMessage.set({ kind: 'error', key: 'lists.branchPattern.invalid' });
      return;
    }
    this.busy.set(true);
    try {
      this.pattern.set((await this.api.saveBranchPattern(pattern)).pattern);
      this.patternMessage.set({ kind: 'saved', key: 'lists.saved' });
    } catch (e) {
      this.patternMessage.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }

  private update(list: string, change: (entries: Draft[]) => Draft[]) {
    this.drafts.update((d) => (d ? { ...d, [list]: change(d[list] ?? []) } : d));
    this.message.set(null);
  }

  private show(lists: TenantLists) {
    this.drafts.set(
      Object.fromEntries(Object.entries(lists).map(([k, entries]) => [k, entries.map((e) => ({ key: e.key, label: e.label ?? '' }))])),
    );
  }
}
