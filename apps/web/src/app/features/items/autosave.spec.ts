import { Autosaver, type SaveOutcome } from './autosave';

describe('Autosaver (US-205, US-206)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const ok = (): SaveOutcome => ({ ok: true, savedAt: '2026-12-21T08:00:00Z' });

  it('saves once, a second after the last change', async () => {
    const save = vi.fn(async () => ok());
    const a = new Autosaver(save, 1000);
    a.changed();
    await vi.advanceTimersByTimeAsync(500);
    a.changed();
    await vi.advanceTimersByTimeAsync(999);
    expect(save).not.toHaveBeenCalled();
    expect(a.state()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(a.state()).toBe('saved');
    expect(a.savedAt()).toBe('2026-12-21T08:00:00Z');
  });

  it('never runs two saves at once; changes made during a save are saved after it', async () => {
    let release!: () => void;
    const save = vi.fn(() => new Promise<SaveOutcome>((r) => (release = () => r(ok()))));
    const a = new Autosaver(save, 10);
    a.changed();
    await vi.advanceTimersByTimeAsync(10);
    a.changed();
    await vi.advanceTimersByTimeAsync(10);
    expect(save).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.state()).toBe('saved');
  });

  it('retries after a network failure', async () => {
    const save = vi.fn<() => Promise<SaveOutcome>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ok());
    const a = new Autosaver(save, 10, 5000);
    a.changed();
    await vi.advanceTimersByTimeAsync(10);
    expect(a.state()).toBe('failed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(a.state()).toBe('saved');
  });

  it('stops after a colleague saved in between, until the page is reloaded', async () => {
    const save = vi.fn(async (): Promise<SaveOutcome> => ({ ok: false, reason: 'conflict' }));
    const a = new Autosaver(save, 10);
    a.changed();
    await vi.advanceTimersByTimeAsync(10);
    expect(a.state()).toBe('conflict');
    a.changed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(a.hasUnsaved).toBe(true);
    a.reset();
    expect(a.state()).toBe('idle');
  });

  it('flush saves what is waiting straight away', async () => {
    const save = vi.fn(async () => ok());
    const a = new Autosaver(save, 1000);
    a.changed();
    await a.flush();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
