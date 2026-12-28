import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, ElementRef, input, model, output, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ItemComment, NewComment } from '../../core/comments.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

export interface Person {
  id: string;
  displayName: string;
}

/** The people a text mentions: those picked with @ whose "@Name" is still in it. */
export function mentionsIn(text: string, picked: readonly Person[]): string[] {
  return [...new Set(picked.filter((p) => text.includes(`@${p.displayName}`)).map((p) => p.id))];
}

/** The "@query" being typed just before the caret, if any. */
export function mentionQuery(text: string, caret: number): string | null {
  const match = /(^|\s)@([^\s@]{0,30})$/.exec(text.slice(0, caret));
  return match ? match[2] : null;
}

/**
 * Comments on one field, or on the whole item (field = null): threads with
 * replies, Resolve / Reopen, and a box to write with @mentions (US-215, US-216).
 */
@Component({
  selector: 'app-comments',
  imports: [LocalDatePipe, NgTemplateOutlet, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  templateUrl: './comments.html',
  styleUrl: './comments.scss',
})
export class Comments {
  /** Comments of this field (or of the whole item), oldest first. */
  readonly comments = input.required<ItemComment[]>();
  readonly field = input<string | null>(null);
  readonly members = input<Person[]>([]);
  readonly canComment = input(false);
  /** Collapsed under a field until opened; the whole-item list is always open. */
  readonly open = model(false);
  /** A comment to show first and highlight (from a notification link). */
  readonly highlight = input<string | null>(null);

  /** The page posts it and calls done(true) once saved, so a failed post keeps the text. */
  readonly add = output<{ comment: NewComment; done: (ok: boolean) => void }>();
  readonly resolve = output<{ id: string; resolved: boolean }>();

  protected readonly threads = computed(() => {
    const all = this.comments();
    return all.filter((c) => !c.parentId).map((c) => ({ comment: c, replies: all.filter((r) => r.parentId === c.id) }));
  });
  protected readonly openCount = computed(() => this.threads().filter((t) => !t.comment.resolvedAt).length);

  /** Which box is being written in: 'new' or the thread being answered. */
  protected readonly writing = signal<string | null>(null);
  protected readonly text = signal('');
  protected readonly suggestions = signal<Person[]>([]);
  private picked: Person[] = [];
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  protected startWriting(target: string) {
    this.writing.set(target);
    this.text.set('');
    this.picked = [];
    this.suggestions.set([]);
    setTimeout(() => this.box()?.nativeElement.focus());
  }

  protected typed(area: HTMLTextAreaElement) {
    this.text.set(area.value);
    const query = mentionQuery(area.value, area.selectionStart ?? area.value.length);
    const q = query?.toLocaleLowerCase();
    this.suggestions.set(q === undefined ? [] : this.members().filter((m) => m.displayName.toLocaleLowerCase().includes(q)).slice(0, 6));
  }

  /** Replaces the "@query" with the person's name. */
  protected pick(person: Person, area: HTMLTextAreaElement) {
    const caret = area.selectionStart ?? area.value.length;
    const before = area.value.slice(0, caret).replace(/@([^\s@]{0,30})$/, `@${person.displayName} `);
    area.value = before + area.value.slice(caret);
    area.setSelectionRange(before.length, before.length);
    area.focus();
    this.picked.push(person);
    this.text.set(area.value);
    this.suggestions.set([]);
  }

  protected keydown(event: KeyboardEvent, area: HTMLTextAreaElement) {
    const first = this.suggestions()[0];
    if (first && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault();
      this.pick(first, area);
    } else if (event.key === 'Escape') {
      this.suggestions.set([]);
    }
  }

  protected readonly sending = signal(false);
  protected readonly failed = signal(false);

  protected send(parentId: string | null) {
    const body = this.text().trim();
    if (!body || this.sending()) return;
    this.sending.set(true);
    this.failed.set(false);
    this.add.emit({
      comment: {
        body,
        field: parentId ? undefined : (this.field() ?? undefined),
        parentId: parentId ?? undefined,
        mentionIds: mentionsIn(body, this.picked),
      },
      done: (ok) => {
        this.sending.set(false);
        this.failed.set(!ok);
        if (ok) {
          this.writing.set(null);
          this.text.set('');
        }
      },
    });
  }
}
