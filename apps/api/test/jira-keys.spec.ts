/** US-1902: a company's Jira keys are renewed on their own, safely, and never outlive a disconnection. */
import { beforeEach, describe, expect, it } from 'vitest';
import { JiraError } from '../src/integrations/jira/jira-client.js';
import { JiraKeys } from '../src/integrations/jira/jira-keys.js';
import { FakeSecretStore } from './helpers.js';

const T = 'tenant-1';
const NAME = 't-tenant-1-jira';

/** Atlassian's rule: each refresh token works once and gives the next. */
class Atlassian {
  current = 'r0';
  count = 0;
  expiresInSeconds = 3600;
  onRefresh: () => void = () => {};
  async refresh(token: string) {
    await new Promise((r) => setTimeout(r, 2));
    if (token !== this.current) throw new JiraError('JIRA_APPROVAL_NEEDED', 'spent', 403);
    this.count++;
    this.current = `r${this.count}`;
    this.onRefresh();
    return { accessToken: `a${this.count}`, refreshToken: this.current, expiresInSeconds: this.expiresInSeconds };
  }
}

let atlassian: Atlassian;
let secrets: FakeSecretStore;
let keys: JiraKeys;
beforeEach(() => {
  atlassian = new Atlassian();
  secrets = new FakeSecretStore();
  secrets.values.set(NAME, 'r0');
  keys = new JiraKeys(atlassian, secrets);
});
const token = () => keys.use(T, async (t) => t);

describe("a company's Jira keys", () => {
  it('stores the new refresh token before the access token is used', async () => {
    const storedDuringCall = await keys.use(T, async () => secrets.values.get(NAME));
    expect(storedDuringCall).toBe('r1');
  });

  it('renews once for many calls at the same time, then reuses the access token', async () => {
    expect(await Promise.all([token(), token(), token()])).toEqual(['a1', 'a1', 'a1']);
    expect(await token()).toBe('a1');
    expect(atlassian.count).toBe(1);
  });

  it('renews again when the access token is about to end', async () => {
    atlassian.expiresInSeconds = 60;
    expect([await token(), await token()]).toEqual(['a1', 'a2']);
  });

  it('renews and tries once more when Jira refuses the token, and only once', async () => {
    const used: string[] = [];
    const refuse = (times: number) => async (t: string) => {
      used.push(t);
      if (used.length <= times) throw new JiraError('JIRA_SIGN_IN_FAILED', 'no', 401);
      return 'done';
    };
    expect(await keys.use(T, refuse(1))).toBe('done');
    expect(used).toEqual(['a1', 'a2']);
    used.length = 0;
    await expect(keys.use(T, refuse(9))).rejects.toMatchObject({ code: 'JIRA_SIGN_IN_FAILED' });
    expect(used).toHaveLength(2);
  });

  it('takes the newer keys when another copy of the API renewed them first', async () => {
    const other = new JiraKeys(atlassian, secrets);
    // Both read r0; the other copy spends it while this one is on its way.
    const get = secrets.get.bind(secrets);
    let first = true;
    secrets.get = async (n) => {
      const value = await get(n);
      if (first) {
        first = false;
        await other.use(T, async () => null);
      }
      return value;
    };
    expect(await token()).toBe('a2');
    expect(secrets.values.get(NAME)).toBe('r2');
  });

  it('asks for a new approval when the keys no longer work, and keeps other companies working', async () => {
    secrets.values.set(NAME, 'withdrawn');
    secrets.values.set('t-tenant-2-jira', 'r0');
    await expect(token()).rejects.toMatchObject({ code: 'JIRA_APPROVAL_NEEDED' });
    expect(await keys.use('tenant-2', async (t) => t)).toBe('a1');
    expect(secrets.values.get(NAME)).toBe('withdrawn');
  });

  it('forgets everything when disconnected, also when that happens during a renewal', async () => {
    await token();
    await keys.forget(T);
    expect(secrets.values.has(NAME)).toBe(false);
    await expect(token()).rejects.toMatchObject({ code: 'JIRA_APPROVAL_NEEDED' });

    await keys.save(T, { accessToken: 'x', refreshToken: atlassian.current, expiresInSeconds: 0 });
    atlassian.onRefresh = () => secrets.values.delete(NAME);
    await expect(token()).rejects.toMatchObject({ code: 'JIRA_APPROVAL_NEEDED' });
    expect(secrets.values.has(NAME)).toBe(false);
  });

  it('uses the keys of a new approval at once', async () => {
    await token();
    await keys.save(T, { accessToken: 'fresh', refreshToken: 'n1', expiresInSeconds: 3600 });
    expect(await token()).toBe('fresh');
    expect(secrets.values.get(NAME)).toBe('n1');
  });
});
