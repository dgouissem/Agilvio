import { JiraError, type JiraAnswer } from './jira-client.js';

const HOUR = 3_600_000;
/** When Jira asks to wait without saying how long. */
const DEFAULT_WAIT_SECONDS = 60;

/** What one visit to Jira took (US-1911). */
export interface JiraUse {
  calls: number;
  points: number;
  refused: number;
}

/**
 * US-1911: keeps the platform within Jira's hourly allowance, which all
 * companies share. When Jira asks to wait, nothing calls it before that
 * time. When little is left, reading waits for the next hour and leaves the
 * rest to the sends. Kept in memory: another copy of the API learns it from
 * its own first answer.
 */
export class JiraAllowance {
  private readonly sites = new Map<string, number>();
  private everyone = 0;
  private reads = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Refuses a call that Jira asked to hold back. */
  check(siteId: string) {
    this.wait(Math.max(this.everyone, this.sites.get(siteId) ?? 0), 'Jira asked to wait.');
  }

  /** The same for reading progress, which can wait more easily than a send. */
  checkRead(siteId: string) {
    this.check(siteId);
    this.wait(this.reads, "Little of Jira's hourly allowance is left: it is kept for sending.");
  }

  /** Counts a visit's answers, and learns from them. */
  meter(siteId: string): { use: JiraUse; meter: (answer: JiraAnswer) => void } {
    const use: JiraUse = { calls: 0, points: 0, refused: 0 };
    return {
      use,
      meter: (a) => {
        use.calls++;
        use.points += a.points;
        // The allowance starts again at every full hour.
        if (a.nearLimit) this.reads = (Math.floor(this.now() / HOUR) + 1) * HOUR;
        if (a.status !== 429) return;
        use.refused++;
        const until = this.now() + (a.retryAfterSeconds ?? DEFAULT_WAIT_SECONDS) * 1000;
        if (a.reason === 'jira-quota-global-based') this.everyone = Math.max(this.everyone, until);
        // One issue changed too often: only that send waits.
        else if (a.reason !== 'jira-per-issue-on-write') this.sites.set(siteId, Math.max(this.sites.get(siteId) ?? 0, until));
      },
    };
  }

  private wait(until: number, why: string) {
    const seconds = Math.ceil((until - this.now()) / 1000);
    if (seconds > 0) throw new JiraError('JIRA_BUSY', why, 429, seconds);
  }
}

/** The start of the hour a time is in: usage is kept per hour. */
export const hourOf = (time: Date) => new Date(Math.floor(time.getTime() / HOUR) * HOUR);
