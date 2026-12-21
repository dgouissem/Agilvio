import { signal } from '@angular/core';

export type SaveState = 'idle' | 'waiting' | 'saving' | 'saved' | 'failed' | 'invalid' | 'conflict';

/** What one save attempt ended with. */
export type SaveOutcome = { ok: true; savedAt: string } | { ok: false; reason: 'failed' | 'invalid' | 'conflict' };

/**
 * Saves a draft about a second after the last change (US-205). One save runs
 * at a time; changes made meanwhile are saved right after it. A network
 * failure is retried; a refused save (wrong value, or a colleague saved in
 * between: US-206) waits for the person.
 */
export class Autosaver {
  readonly state = signal<SaveState>('idle');
  readonly savedAt = signal<string | null>(null);

  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    private readonly save: () => Promise<SaveOutcome>,
    private readonly delayMs = 1000,
    private readonly retryMs = 5000,
  ) {}

  /** The person changed something. */
  changed() {
    if (this.stopped || this.state() === 'conflict') return;
    this.state.set('waiting');
    this.schedule(this.delayMs);
  }

  /** Saves now if anything is waiting, for example before leaving the page. */
  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      await this.run();
    }
    await this.running;
  }

  get hasUnsaved() {
    return ['waiting', 'saving', 'failed', 'invalid', 'conflict'].includes(this.state());
  }

  /** After a reload the draft starts clean again. */
  reset() {
    this.cancel();
    this.state.set('idle');
    this.stopped = false;
  }

  stop() {
    this.cancel();
    this.stopped = true;
  }

  private cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.again = false;
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, ms);
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      this.state.set('saving');
      const outcome = await this.save().catch((): SaveOutcome => ({ ok: false, reason: 'failed' }));
      this.running = null;
      if (this.stopped) return;
      if (outcome.ok) {
        this.savedAt.set(outcome.savedAt);
        if (this.again) {
          this.again = false;
          await this.run();
        } else if (!this.timer) {
          this.state.set('saved');
        }
        return;
      }
      this.again = false;
      this.state.set(outcome.reason);
      if (outcome.reason === 'failed') this.schedule(this.retryMs);
    })();
    return this.running;
  }
}
