import { secretName, type SecretStore } from '../secrets/secret-store.js';
import { JiraError, type JiraClient, type JiraTokens } from './jira-client.js';

/** An access token is renewed this long before it ends. */
const MARGIN_MS = 5 * 60_000;

/**
 * US-1902: each company's Jira keys. The refresh token lives in the secret
 * store and changes at every renewal, so the new one is stored before the
 * access token is used. Access tokens stay in memory.
 */
export class JiraKeys {
  private readonly access = new Map<string, { token: string; until: number }>();
  /** One thing at a time per company: two renewals at once would spend the same refresh token. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly client: Pick<JiraClient, 'refresh'>,
    private readonly secrets: SecretStore,
  ) {}

  /** Keeps the keys of a new approval. */
  save(tenantId: string, tokens: JiraTokens) {
    return this.inTurn(tenantId, () => this.keep(tenantId, tokens));
  }

  /** Disconnected: nothing of the company's keys stays. */
  forget(tenantId: string) {
    return this.inTurn(tenantId, async () => {
      this.access.delete(tenantId);
      await this.secrets.remove(name(tenantId));
    });
  }

  /** Runs a call with a valid access token; when Jira refuses the token, renews it and tries once more. */
  async use<T>(tenantId: string, call: (accessToken: string) => Promise<T>): Promise<T> {
    const token = await this.token(tenantId);
    try {
      return await call(token);
    } catch (e) {
      if (!(e instanceof JiraError) || e.code !== 'JIRA_SIGN_IN_FAILED') throw e;
      return call(await this.token(tenantId, token));
    }
  }

  private token(tenantId: string, refused?: string) {
    return this.inTurn(tenantId, async () => {
      const held = this.access.get(tenantId);
      if (held && held.until > Date.now() && held.token !== refused) return held.token;
      return this.renew(tenantId);
    });
  }

  private async renew(tenantId: string) {
    let spent = await this.stored(tenantId);
    let tokens: JiraTokens;
    try {
      tokens = await this.client.refresh(spent);
    } catch (e) {
      if (!(e instanceof JiraError) || e.code !== 'JIRA_APPROVAL_NEEDED') throw e;
      // Another copy of the API may have renewed the keys in the meantime.
      const now = await this.stored(tenantId);
      if (now === spent) throw e;
      spent = now;
      tokens = await this.client.refresh(spent);
    }
    // Disconnected by another copy of the API while renewing: do not bring the keys back.
    await this.stored(tenantId);
    await this.keep(tenantId, tokens);
    return tokens.accessToken;
  }

  private async keep(tenantId: string, tokens: JiraTokens) {
    this.access.delete(tenantId);
    await this.secrets.put(name(tenantId), tokens.refreshToken);
    this.access.set(tenantId, { token: tokens.accessToken, until: Date.now() + tokens.expiresInSeconds * 1000 - MARGIN_MS });
  }

  private async stored(tenantId: string) {
    const token = await this.secrets.get(name(tenantId));
    if (!token) throw new JiraError('JIRA_APPROVAL_NEEDED', 'Jira is not connected.');
    return token;
  }

  private inTurn<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(tenantId) ?? Promise.resolve()).then(work, work);
    this.queues.set(tenantId, run);
    const done = () => {
      if (this.queues.get(tenantId) === run) this.queues.delete(tenantId);
    };
    run.then(done, done);
    return run;
  }
}

const name = (tenantId: string) => secretName(tenantId, 'jira');
