/** US-1911: staying within Jira's hourly allowance. */
import { describe, expect, it } from 'vitest';
import { JiraAllowance } from '../src/integrations/jira/jira-allowance.js';

const START = Date.parse('2026-12-25T10:30:00Z');
const ok = { status: 200, points: 1, nearLimit: false };

describe('US-1911 the hourly allowance', () => {
  const setup = () => {
    const clock = { at: START };
    const allowance = new JiraAllowance(() => clock.at);
    return { clock, allowance, tell: (site: string, answer: object) => allowance.meter(site).meter({ ...ok, ...answer }) };
  };

  it('counts calls, points and refusals', () => {
    const { use, meter } = setup().allowance.meter('one');
    meter({ ...ok, points: 101 });
    meter({ ...ok, status: 429, retryAfterSeconds: 5 });
    expect(use).toEqual({ calls: 2, points: 102, refused: 1 });
  });

  it('calls a site again only when Jira allows it, and leaves the others alone', () => {
    const { clock, allowance, tell } = setup();
    tell('one', { status: 429, retryAfterSeconds: 120, reason: 'jira-quota-tenant-based' });
    expect(() => allowance.check('one')).toThrow(expect.objectContaining({ code: 'JIRA_BUSY', retryAfterSeconds: 120 }));
    allowance.check('two');
    clock.at += 121_000;
    allowance.check('one');
  });

  it('holds back every company when the shared allowance is used up, and nobody for one busy issue', () => {
    const { allowance, tell } = setup();
    tell('one', { status: 429, retryAfterSeconds: 5, reason: 'jira-per-issue-on-write' });
    allowance.check('one');
    tell('one', { status: 429, retryAfterSeconds: 600, reason: 'jira-quota-global-based' });
    expect(() => allowance.check('two')).toThrow(expect.objectContaining({ retryAfterSeconds: 600 }));
  });

  it('keeps the last part of the hour for sends', () => {
    const { clock, allowance, tell } = setup();
    tell('one', { nearLimit: true });
    allowance.check('two');
    expect(() => allowance.checkRead('two')).toThrow(expect.objectContaining({ code: 'JIRA_BUSY', retryAfterSeconds: 1800 }));
    clock.at += 1_800_000;
    allowance.checkRead('two');
  });
});
