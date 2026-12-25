import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { APP_CONFIG, GITHUB_CLIENT } from '../../tokens.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { stopIssues } from './issues-switch.js';
import { GitHubError, type GitHubClient, type GitHubRepository } from './github-client.js';

const KIND = 'github';
/** How long an installation started from the platform may take to come back. */
const STATE_MINUTES = 30;

/** US-702: one subfolder per stage under the project's folder. */
export const STAGE_FOLDERS = {
  business_request: '01-business-request',
  epic: '02-epics',
  feature: '03-features',
  functional_spec: '04-functional-specs',
  user_story: '05-user-stories',
  // Release 3 (US-1306): existing project homes gain these on their own.
  ux_ui_design: '06-ux-ui-design',
  technical_spec: '07-technical-specs',
  development_preparation: '08-development-plans',
  test_strategy: '09-test-strategy',
  // Release 4 (US-1706): a release's files go one folder deeper, named after it.
  implementation: '10-implementation',
  qa_validation: '11-qa-validation',
  acceptance_release: '12-releases',
} as const;

const FOLDER = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
// Git ref names: no spaces, "..", "~^:?*[\" or a leading/trailing slash or dot.
const BRANCH = /^(?!\/|.*\/$|.*\/\/|.*\.\.|.*@\{|\.|.*\.lock$|.*\.$)[A-Za-z0-9._\/-]{1,200}$/;

export interface GitHubSettings {
  installationId: number;
  account: string;
  accountType: string;
  repositorySelection: string;
  repositories: GitHubRepository[];
}

const authorizeInput = z.object({ installationId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
const repositoriesInput = z.object({ repositoryIds: z.array(z.number().int().positive()).max(100) });
const mappingInput = z.object({
  repositoryId: z.number().int().positive(),
  branch: z.string().trim().regex(BRANCH).optional(),
  folder: z
    .string()
    .trim()
    .transform((f) => f.replace(/^\/+|\/+$/g, ''))
    .pipe(z.string().max(200).regex(FOLDER).refine((f) => !f.split('/').some((p) => p === '.' || p === '..'), { message: 'invalid_format' }))
    .optional(),
  /** US-705: also publish the AI master prompts and coding-tool files. */
  publishPrompts: z.boolean().optional(),
});

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  }
  return r.data;
};

/** Turns a GitHub failure into an answer the screen can explain. */
export function gitHubFailure(e: unknown): never {
  if (e instanceof GitHubError) throw new BadGatewayException({ code: e.code, message: e.message });
  throw e;
}

/** The installation's own page on GitHub, where an owner also accepts new permissions. */
export function manageUrl(webUrl: string, s: Pick<GitHubSettings, 'account' | 'accountType' | 'installationId'>) {
  return `${webUrl.replace(/\/$/, '')}/${s.accountType === 'Organization' ? `organizations/${encodeURIComponent(s.account)}/` : ''}settings/installations/${s.installationId}`;
}

/** The default home of a project's documents (US-702). */
export function defaultFolder(projectKey: string) {
  return `docs/projects/${projectKey.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
}

/**
 * GitHub connection and repository mapping (Epic 7, F7.1). A company
 * installs the platform's GitHub App on its organisation, giving it access
 * on GitHub to some repositories only; the tenant admin then chooses which
 * of those the platform may use (US-701). Each project gets one repository
 * and folder (US-702). Publishing (F7.2) and code links (F7.3) use `target`
 * and the saved mapping.
 */
@Injectable()
export class GitHubService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GITHUB_CLIENT) private readonly github: GitHubClient,
  ) {}

  // ----- US-701: the company's installation (tenant admin) -----

  async connection(ctx: TenantContext) {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    return { configured: this.github.configured(), connection: row ? this.present(row) : null };
  }

  /** Step 1: where to install the App on GitHub. GitHub then sends the admin to the setup page with the installation number. */
  install() {
    if (!this.github.configured()) throw new ConflictException({ code: 'GITHUB_NOT_CONFIGURED' });
    return { url: this.github.installUrl() };
  }

  /**
   * Step 2: GitHub's installation number alone cannot be trusted, so the
   * admin confirms on GitHub who they are. The signed state carries the
   * company, the person and the installation to the way back.
   */
  authorize(ctx: TenantContext, raw: unknown) {
    const input = parse(authorizeInput, raw);
    if (!this.github.configured()) throw new ConflictException({ code: 'GITHUB_NOT_CONFIGURED' });
    return { url: this.github.authorizeUrl(this.sign(ctx, input.installationId), this.callbackUrl()) };
  }

  /**
   * Step 3: GitHub sends the browser back to the API with a code and the
   * state (to the API, so the code never meets the platform's own sign-in).
   * The state proves who started it; the code shows the person really has
   * that installation, so a company can never claim another company's
   * installation by its number. Answers with where to send the browser.
   */
  async callback(query: { code?: string; state?: string; error?: string }): Promise<string> {
    const settings = `${this.config.WEB_ORIGIN.replace(/\/$/, '')}/settings`;
    const fail = (code: string) => `${settings}?github_error=${encodeURIComponent(code)}`;
    try {
      if (query.error) return fail('GITHUB_SIGN_IN_FAILED');
      const claims = this.verify(query.state ?? '');
      if (!query.code || query.code.length > 200) return fail('GITHUB_SIGN_IN_FAILED');
      // Still a tenant admin of that company.
      const admin = await this.db.withTenant({ tenantId: claims.t, userId: claims.u }, (tx) =>
        tx.tenantMembership.findFirst({ where: { userId: claims.u, status: 'active', tenantAdmin: true }, select: { id: true } }),
      );
      if (!admin) return fail('FORBIDDEN');
      const ctx: TenantContext = { correlationId: randomUUID(), userId: claims.u, email: '', platformOperator: false, tenantId: claims.t, tenantAdmin: true };
      await this.connect(ctx, claims.i, query.code);
      return `${settings}?github=installed`;
    } catch (e) {
      const code = (e as { response?: { code?: unknown } }).response?.code;
      if (typeof code === 'string' && /^[A-Z_]{3,60}$/.test(code)) return fail(code);
      if (e instanceof GitHubError) return fail(e.code);
      throw e;
    }
  }

  private async connect(ctx: TenantContext, installationId: number, code: string) {
    const mine = await this.github.userInstallations(code).catch(gitHubFailure);
    if (!mine.includes(installationId)) throw new ForbiddenException({ code: 'GITHUB_INSTALLATION_NOT_YOURS' });
    const installation = await this.github.installation(installationId).catch(gitHubFailure);

    const existing = await this.db.withTenant(ctx, (tx) => this.row(tx));
    const before = existing ? (existing.settings as unknown as GitHubSettings) : null;
    // The same installation keeps its chosen repositories; a new one starts with none (US-701).
    const repositories = before && before.installationId === installation.id ? before.repositories : [];
    const settings: GitHubSettings = {
      installationId: installation.id,
      account: installation.account.login,
      accountType: installation.account.type,
      repositorySelection: installation.repositorySelection,
      repositories,
    };
    const row = await this.db.withTenant(ctx, async (tx) => {
      const data = { status: 'active', settings: settings as object, secretRef: null, updatedById: ctx.userId, lastTestedAt: null, lastTestOk: null, lastTestMessage: null };
      // Its approval of issues belonged to the other installation.
      if (before && before.installationId !== installation.id) await stopIssues(tx, this.audit, ctx);
      const saved = await (existing
        ? tx.integrationConnection.update({ where: { id: existing.id }, data })
        : tx.integrationConnection.create({ data: { ...data, tenantId: ctx.tenantId, kind: KIND, createdById: ctx.userId } })
      ).catch((e: unknown) => {
        // Another company already uses this installation: refused rather than shared.
        if ((e as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'GITHUB_INSTALLATION_IN_USE' });
        throw e;
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: existing ? 'integration.updated' : 'integration.connected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        details: {
          kind: KIND,
          installationId: installation.id,
          account: installation.account.login,
          repositorySelection: installation.repositorySelection,
          before: before ? { installationId: before.installationId, account: before.account } : null,
        },
      });
      return saved;
    });
    return this.present(row);
  }

  /** Every repository the installation reaches on GitHub, with the ones the platform may use marked. */
  async repositories(ctx: TenantContext) {
    const { settings } = await this.target(ctx);
    const visible = await this.github.repositories(settings.installationId).catch(gitHubFailure);
    const chosen = new Set(settings.repositories.map((r) => r.id));
    return {
      repositories: visible.map((r) => ({ ...r, chosen: chosen.has(r.id) })),
      // Chosen earlier but no longer reachable (removed from the installation on GitHub).
      missing: settings.repositories.filter((r) => !visible.some((v) => v.id === r.id)),
    };
  }

  /** US-701: the repositories the platform may use, from those the installation reaches. */
  async chooseRepositories(ctx: TenantContext, raw: unknown) {
    const input = parse(repositoriesInput, raw);
    const { row, settings } = await this.target(ctx);
    const visible = await this.github.repositories(settings.installationId).catch(gitHubFailure);
    const ids = [...new Set(input.repositoryIds)];
    const unknown = ids.filter((id) => !visible.some((r) => r.id === id));
    if (unknown.length) throw new BadRequestException({ code: 'GITHUB_REPOSITORY_NOT_VISIBLE', repositoryIds: unknown });
    const repositories = visible.filter((r) => ids.includes(r.id));

    const saved = await this.db.withTenant(ctx, async (tx) => {
      // A repository still used by a project stays until its project is moved.
      const homes = await tx.gitHubProjectMapping.findMany({ where: { repositoryId: { notIn: ids.map(BigInt) } }, select: { repositoryFullName: true, project: { select: { key: true } } } });
      // US-2002: also where a project's issues go now.
      const issues = await tx.toolMapping.findMany({ where: { system: 'github_issues', project: { projectTool: 'github_issues' }, externalProjectId: { notIn: ids.map(String) } }, select: { externalProjectName: true, project: { select: { key: true } } } });
      const used = [...homes.map((u) => ({ key: u.project.key, repository: u.repositoryFullName })), ...issues.map((u) => ({ key: u.project.key, repository: u.externalProjectName }))];
      if (used.length) throw new ConflictException({ code: 'GITHUB_REPOSITORY_IN_USE', projects: used });
      const next: GitHubSettings = { ...settings, repositories };
      const updated = await tx.integrationConnection.update({ where: { id: row.id }, data: { settings: next as object, updatedById: ctx.userId } });
      const before = new Set(settings.repositories.map((r) => r.fullName));
      const after = new Set(repositories.map((r) => r.fullName));
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.repositories_chosen',
        recordType: 'IntegrationConnection',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, added: [...after].filter((n) => !before.has(n)), removed: [...before].filter((n) => !after.has(n)), count: repositories.length },
      });
      return updated;
    });
    return this.present(saved);
  }

  /** US-701 connection test: the App can sign in to the installation and still sees the chosen repositories. */
  async test(ctx: TenantContext) {
    const { row, settings } = await this.target(ctx);
    let ok = true;
    let code: string | null = null;
    let message: string;
    let visible = 0;
    let missing: string[] = [];
    try {
      const repos = await this.github.repositories(settings.installationId);
      visible = repos.length;
      missing = settings.repositories.filter((r) => !repos.some((v) => v.id === r.id)).map((r) => r.fullName);
      if (missing.length) {
        ok = false;
        code = 'GITHUB_REPOSITORY_MISSING';
        message = `No longer reachable: ${missing.join(', ')}`;
      } else {
        message = `${visible} repository(ies) visible, ${settings.repositories.length} chosen`;
      }
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      ok = false;
      code = e.code;
      message = e.message;
    }
    await this.db.withTenant(ctx, async (tx) => {
      await tx.integrationConnection.update({ where: { id: row.id }, data: { lastTestedAt: new Date(), lastTestOk: ok, lastTestMessage: message.slice(0, 500) } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.tested',
        recordType: 'IntegrationConnection',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, ok, code, visible, missing },
      });
    });
    return { ok, code, message, visible, chosen: settings.repositories.length, missing };
  }

  /**
   * Switches the connection off; project mappings are kept for a later
   * reconnect. Removing the App from the organisation is done on GitHub.
   */
  async disconnect(ctx: TenantContext) {
    const existing = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!existing || existing.status !== 'active') throw new NotFoundException({ code: 'NOT_CONNECTED' });
    const s = existing.settings as unknown as GitHubSettings;
    const row = await this.db.withTenant(ctx, async (tx) => {
      const saved = await tx.integrationConnection.update({ where: { id: existing.id }, data: { status: 'disconnected', updatedById: ctx.userId } });
      await stopIssues(tx, this.audit, ctx);
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.disconnected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, installationId: s.installationId, account: s.account },
      });
      return saved;
    });
    return this.present(row);
  }

  /** The company's active installation, for this Feature and the ones after it. */
  async target(ctx: TenantContext): Promise<{ row: { id: string }; settings: GitHubSettings }> {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!row || row.status !== 'active') throw new ConflictException({ code: 'GITHUB_NOT_CONNECTED' });
    return { row, settings: row.settings as unknown as GitHubSettings };
  }

  // ----- US-702: a project's repository and folder (project admin) -----

  async mapping(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const [connection, mapping, project] = await Promise.all([
        this.row(tx),
        tx.gitHubProjectMapping.findUnique({ where: { tenantId_projectId: { tenantId: ctx.tenantId, projectId } } }),
        tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { key: true } }),
      ]);
      const settings = connection?.status === 'active' ? (connection.settings as unknown as GitHubSettings) : null;
      return {
        connected: Boolean(settings),
        account: settings?.account ?? null,
        repositories: settings?.repositories ?? [],
        suggestedFolder: defaultFolder(project.key),
        stageFolders: STAGE_FOLDERS,
        mapping: mapping && this.presentMapping(mapping),
      };
    });
  }

  async saveMapping(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(mappingInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    const { row: connection, settings } = await this.target(ctx);
    const repository = settings.repositories.find((r) => r.id === input.repositoryId);
    if (!repository) throw new BadRequestException({ code: 'GITHUB_REPOSITORY_NOT_ALLOWED' });

    await this.db.withTenant(ctx, async (tx) => {
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { key: true } });
      const folder = input.folder || defaultFolder(project.key);
      const branch = input.branch || repository.defaultBranch;
      // Folders of two projects may not overlap, so neither overwrites the other's files.
      const others = await tx.gitHubProjectMapping.findMany({ where: { repositoryId: BigInt(repository.id), projectId: { not: projectId } }, select: { folder: true, project: { select: { key: true } } } });
      const overlap = others.find((o) => o.folder === folder || folder.startsWith(`${o.folder}/`) || o.folder.startsWith(`${folder}/`));
      if (overlap) throw new ConflictException({ code: 'GITHUB_FOLDER_IN_USE', project: overlap.project.key, folder: overlap.folder });

      const before = await tx.gitHubProjectMapping.findUnique({ where: { tenantId_projectId: { tenantId: ctx.tenantId, projectId } } });
      const publishPrompts = input.publishPrompts ?? before?.publishPrompts ?? false;
      const data = { connectionId: connection.id, repositoryId: BigInt(repository.id), repositoryFullName: repository.fullName, branch, folder, publishPrompts, updatedById: ctx.userId };
      const saved = await tx.gitHubProjectMapping.upsert({
        where: { tenantId_projectId: { tenantId: ctx.tenantId, projectId } },
        create: { ...data, tenantId: ctx.tenantId, projectId, createdById: ctx.userId },
        update: data,
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.github_mapped',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: {
          mappingId: saved.id,
          repository: repository.fullName,
          branch,
          folder,
          publishPrompts,
          before: before ? { repository: before.repositoryFullName, branch: before.branch, folder: before.folder, publishPrompts: before.publishPrompts } : null,
        },
      });
      // US-705: the AI files go out when asked for, and again to a new home.
      const moved = !before || before.repositoryId !== data.repositoryId || before.branch !== branch || before.folder !== folder;
      if (publishPrompts && (moved || !before?.publishPrompts)) {
        await enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId: null, kind: 'publish_prompts', dedupeKey: `gh-prompts:${projectId}`, payload: {}, createdById: ctx.userId });
      }
    });
    return this.mapping(ctx, projectId);
  }

  async removeMapping(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    await this.db.withTenant(ctx, async (tx) => {
      const existing = await tx.gitHubProjectMapping.findUnique({ where: { tenantId_projectId: { tenantId: ctx.tenantId, projectId } } });
      if (!existing) throw new NotFoundException({ code: 'NOT_FOUND' });
      await tx.gitHubProjectMapping.delete({ where: { id: existing.id } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.github_unmapped',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { repository: existing.repositoryFullName, branch: existing.branch, folder: existing.folder },
      });
    });
  }

  // ----- the install state -----

  private stateKey() {
    const secret = this.config.GITHUB_APP_CLIENT_SECRET ?? (this.config.GITHUB_API === 'fake' ? 'fake-github-state-key' : null);
    if (!secret) throw new ConflictException({ code: 'GITHUB_NOT_CONFIGURED' });
    return createHmac('sha256', 'github-install-state').update(secret).digest();
  }

  private callbackUrl() {
    return `${this.config.API_PUBLIC_URL.replace(/\/$/, '')}/api/v1/github/callback`;
  }

  private sign(ctx: TenantContext, installationId: number, now = Date.now()) {
    const body = Buffer.from(JSON.stringify({ t: ctx.tenantId, u: ctx.userId, i: installationId, e: now + STATE_MINUTES * 60_000, n: randomBytes(8).toString('hex') })).toString('base64url');
    return `${body}.${createHmac('sha256', this.stateKey()).update(body).digest('base64url')}`;
  }

  private verify(state: string) {
    const [body, mac] = state.split('.');
    const expected = createHmac('sha256', this.stateKey()).update(body ?? '').digest();
    const given = Buffer.from(mac ?? '', 'base64url');
    if (!body || given.length !== expected.length || !timingSafeEqual(given, expected)) throw new BadRequestException({ code: 'GITHUB_STATE_INVALID' });
    let claims: { t?: string; u?: string; i?: number; e?: number };
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException({ code: 'GITHUB_STATE_INVALID' });
    }
    if (!claims.t || !claims.u || !Number.isSafeInteger(claims.i)) throw new BadRequestException({ code: 'GITHUB_STATE_INVALID' });
    if (!claims.e || claims.e < Date.now()) throw new BadRequestException({ code: 'GITHUB_STATE_EXPIRED' });
    return claims as { t: string; u: string; i: number; e: number };
  }

  private row(tx: Tx) {
    return tx.integrationConnection.findFirst({ where: { kind: KIND } });
  }

  private present(row: { id: string; status: string; settings: unknown; lastTestedAt: Date | null; lastTestOk: boolean | null; lastTestMessage: string | null; updatedAt: Date }) {
    const s = row.settings as GitHubSettings;
    return {
      id: row.id,
      status: row.status,
      installationId: s.installationId,
      account: s.account,
      accountType: s.accountType,
      repositorySelection: s.repositorySelection,
      repositories: s.repositories,
      /** Decision Q4: pull_request (default) or direct. */
      publishMethod: (s as GitHubSettings & { publishMethod?: string }).publishMethod ?? 'pull_request',
      manageUrl: manageUrl(this.config.GITHUB_WEB_URL, s),
      lastTestedAt: row.lastTestedAt,
      lastTestOk: row.lastTestOk,
      lastTestMessage: row.lastTestMessage,
      updatedAt: row.updatedAt,
    };
  }

  private presentMapping(m: { repositoryId: bigint; repositoryFullName: string; branch: string; folder: string; publishPrompts: boolean; promptsPublishedAt: Date | null; codeRepositories: unknown; codeScannedAt: Date | null; updatedAt: Date }) {
    return {
      codeRepositories: (m.codeRepositories as { id: number; fullName: string }[] | null) ?? [],
      codeScannedAt: m.codeScannedAt,
      publishPrompts: m.publishPrompts,
      promptsPublishedAt: m.promptsPublishedAt,
      repositoryId: Number(m.repositoryId),
      repositoryFullName: m.repositoryFullName,
      branch: m.branch,
      folder: m.folder,
      stagePaths: Object.fromEntries(Object.entries(STAGE_FOLDERS).map(([stage, sub]) => [stage, `${m.folder}/${sub}/`])),
      url: `${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/${m.repositoryFullName}/tree/${m.branch.split('/').map(encodeURIComponent).join('/')}/${m.folder}`,
      updatedAt: m.updatedAt,
    };
  }
}
