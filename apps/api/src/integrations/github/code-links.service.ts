import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { decide, type PermissionFacts, type Stage } from '../../access/permissions.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { PrismaService } from '../../db/prisma.service.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { CODE_PREFIX } from '../../forms/registry.js';
import { APP_CONFIG, GITHUB_CLIENT } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { GitHubError, type CiState, type GitHubClient, type GitHubPullInfo } from './github-client.js';
import { gitHubFailure, type GitHubSettings } from './github.service.js';

/** The platform's own branches (published documents, US-703): never code. */
const PLATFORM_BRANCH = /^delivery-platform\//;
/** How much of each repository one search reads. */
const PULL_LIMIT = 200;
const BRANCH_LIMIT = 1000;
/** Pull requests no longer in the recent list whose state is checked one by one. */
const REFRESH_LIMIT = 50;
/** Commits whose CI result one search reads (US-1405), the most recently changed pull requests first. */
const CI_LIMIT = 30;

const PREFIXES = Object.values(CODE_PREFIX).join('|');
// BR-12, fe-0012, us_0012: a prefix, "-" or "_", then the number, not inside a longer word or number.
const CODE_IN_TEXT = new RegExp(`(?<![A-Za-z0-9])(${PREFIXES})[-_](\\d{1,6})(?![0-9])`, 'gi');

/** The item codes (such as US-0012) in a branch name or pull request title. */
export function itemCodes(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(CODE_IN_TEXT)) {
    const n = Number(m[2]);
    if (n > 0) found.add(`${m[1]!.toUpperCase()}-${String(n).padStart(4, '0')}`);
  }
  return [...found];
}

const repositoriesInput = z.object({ repositoryIds: z.array(z.number().int().positive()).max(50) });
const linkInput = z.object({ url: z.string().trim().max(2000) });

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  }
  return r.data;
};

type Repo = { id: number; fullName: string };
/** "issue": GitHub has it linked to the item's issue (US-2007). */
type Source = 'auto' | 'issue';
type Found = { source?: Source; itemId: string; repo: Repo; kind: 'pull' | 'branch'; branch: string; number: number | null; title: string | null; url: string; state: string };
/** Projects whose stories are issues on GitHub. */
const ISSUES = { system: 'github_issues', project: { projectTool: 'github_issues' } };
type LinkRow = { id: string; itemId: string; repositoryId: bigint; kind: string; branch: string; number: number | null; state: string; dismissedAt: Date | null };

const keyOf = (l: { itemId: string; repositoryId: bigint | number; kind: string; branch: string; number: number | null }) =>
  l.kind === 'pull' ? `${l.itemId}|${l.repositoryId}|pull|${l.number}` : `${l.itemId}|${l.repositoryId}|branch|${l.branch}`;
const pullState = (p: GitHubPullInfo) => (p.merged ? 'merged' : p.state === 'open' ? 'open' : 'closed');

/**
 * F7.3 Links to code (US-707, US-708). The branches and pull requests of
 * the project's code repositories are searched for item codes (US-0012 in
 * "feature/us-0012-login" or "US-0012: sign in"): each match links the
 * item, and the next searches keep the pull request's state (open, merged,
 * closed) up to date. A person may also link a branch or pull request by
 * its address, or remove a link; a removed link is not found again.
 * Searching runs every few minutes as a sync job (F6.4), and on request.
 */
@Injectable()
export class CodeLinksService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CodeLinksService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    @Inject(GITHUB_CLIENT) private readonly github: GitHubClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    const seconds = this.config.GITHUB_CODE_SCAN_SECONDS;
    if (!seconds) return;
    this.timer = setInterval(() => void this.schedule().catch((e) => this.logger.error(`code search scheduling failed: ${String(e)}`)), seconds * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues a search for every project with a GitHub home; one waiting per project. */
  async schedule() {
    const companies = await this.prisma.$queryRaw<{ id: string }[]>`SELECT app.company_ids() AS id`;
    let queued = 0;
    for (const { id: tenantId } of companies) {
      await this.db.withTenant({ tenantId }, async (tx) => {
        const homes = await tx.gitHubProjectMapping.findMany({ where: { connection: { status: 'active' } }, select: { projectId: true, updatedById: true } });
        const issues = await tx.toolMapping.findMany({ where: { ...ISSUES, connection: { status: 'active' } }, select: { projectId: true, updatedById: true } });
        for (const m of [...homes, ...issues.filter((i) => !homes.some((h) => h.projectId === i.projectId))]) {
          const r = await enqueueSyncJob(tx, tenantId, { projectId: m.projectId, kind: 'scan_code', dedupeKey: `gh-scan:${m.projectId}`, createdById: m.updatedById });
          if (r.created) queued++;
        }
      });
    }
    return queued;
  }

  /** The sync job handler for scan_code. */
  async scanJob(job: SyncJobRun) {
    return this.scan(job.ctx, job.projectId, job.id);
  }

  /** US-707: "Look now" on the item or project page (any project member). */
  async scanNow(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'view');
    try {
      return await this.scan(ctx, projectId, ctx.correlationId);
    } catch (e) {
      if (e instanceof SyncError) throw new ConflictException({ code: e.code, message: e.message });
      return gitHubFailure(e);
    }
  }

  /** The repositories searched: the project's document repository and its code repositories, if the company still allows them. */
  private async home(ctx: TenantContext, projectId: string) {
    const { mapping, issues, connection } = await this.db.withTenant(ctx, async (tx) => ({
      mapping: await tx.gitHubProjectMapping.findFirst({ where: { projectId } }),
      issues: await tx.toolMapping.findFirst({ where: { projectId, ...ISSUES }, include: { connection: { select: { status: true } } } }),
      connection: await tx.integrationConnection.findFirst({ where: { kind: 'github' } }),
    }));
    if (!mapping && !issues) throw new SyncError('GITHUB_NOT_MAPPED', 'The project has no GitHub repository.', false);
    if (connection?.status !== 'active') throw new SyncError('GITHUB_NOT_CONNECTED', 'GitHub is not connected.', false);
    const settings = connection.settings as unknown as GitHubSettings;
    const wanted = [...(mapping ? [Number(mapping.repositoryId), ...((mapping.codeRepositories as unknown as Repo[]) ?? []).map((r) => r.id)] : []), ...(issues ? [Number(issues.externalProjectId)] : [])];
    const allowed = settings.repositories.map((r) => ({ id: r.id, fullName: r.fullName }));
    return { mapping, issues, settings, allowed, repos: allowed.filter((r) => wanted.includes(r.id)) };
  }

  private async scan(ctx: TenantContext, projectId: string, correlationId: string | null) {
    const { mapping, issues, settings, repos, allowed } = await this.home(ctx, projectId);
    const items = await this.db.withTenant(ctx, (tx) => tx.item.findMany({ where: { projectId }, select: { id: true, code: true } }));
    const byCode = new Map(items.map((i) => [i.code, i.id]));

    // Reads GitHub first; the database is written in one go afterwards.
    const found: Found[] = [];
    const seenBranches = new Set<string>();
    const seenPulls = new Set<string>();
    // The head commit of each pull request seen, for its CI result (US-1405).
    const heads = new Map<string, string>();
    for (const repo of repos) {
      const [pulls, branches] = await Promise.all([
        this.github.pulls(settings.installationId, repo.fullName, PULL_LIMIT),
        this.github.branches(settings.installationId, repo.fullName, BRANCH_LIMIT),
      ]);
      for (const p of pulls) {
        seenPulls.add(`${repo.id}|${p.number}`);
        if (p.headSha) heads.set(`${repo.id}|${p.number}`, p.headSha);
        if (PLATFORM_BRANCH.test(p.branch)) continue;
        for (const code of itemCodes(`${p.title} ${p.branch}`)) {
          const itemId = byCode.get(code);
          if (itemId) found.push({ itemId, repo, kind: 'pull', branch: p.branch, number: p.number, title: p.title, url: p.url, state: pullState(p) });
        }
      }
      for (const b of branches) {
        seenBranches.add(`${repo.id}|${b}`);
        if (PLATFORM_BRANCH.test(b)) continue;
        for (const code of itemCodes(b)) {
          const itemId = byCode.get(code);
          if (itemId) found.push({ itemId, repo, kind: 'branch', branch: b, number: null, title: null, url: this.branchUrl(repo.fullName, b), state: 'active' });
        }
      }
    }

    // US-2007: whatever their name, in any repository the company allows.
    const linked = issues?.connection.status === 'active' ? await this.linkedToIssues(ctx, projectId, issues.externalProjectId, settings.installationId, allowed) : [];
    for (const f of linked) {
      if (f.headSha) heads.set(`${f.repo.id}|${f.number}`, f.headSha);
      if (!found.some((x) => keyOf({ ...x, repositoryId: x.repo.id }) === keyOf({ ...f, repositoryId: f.repo.id }))) found.push(f);
    }

    const existing = await this.db.withTenant(ctx, (tx) => tx.codeLink.findMany({ where: { projectId } }));
    const foundKeys = new Set(found.map((f) => keyOf({ ...f, repositoryId: f.repo.id })));
    // Linked pull requests that dropped out of the recent list: their state is read one by one.
    const refreshed = new Map<string, GitHubPullInfo>();
    const stale = existing.filter((l) => l.kind === 'pull' && l.state === 'open' && !seenPulls.has(`${l.repositoryId}|${l.number}`) && !foundKeys.has(keyOf(l)) && allowed.some((r) => r.id === Number(l.repositoryId)));
    for (const l of stale.slice(0, REFRESH_LIMIT)) {
      const p = await this.github.pull(settings.installationId, l.repositoryFullName, l.number!);
      if (p) refreshed.set(l.id, p);
      if (p?.headSha) heads.set(`${l.repositoryId}|${l.number}`, p.headSha);
    }

    const now = new Date();
    const counts = { linked: 0, updated: 0 };
    await this.db.withTenant(ctx, async (tx) => {
      const rows = new Map(existing.map((l) => [keyOf(l), l]));
      for (const f of found) {
        const row = rows.get(keyOf({ ...f, repositoryId: f.repo.id }));
        if (row) {
          if (await this.refresh(tx, row, { title: f.title, branch: f.branch, url: f.url, state: f.state }, now)) counts.updated++;
          continue;
        }
        const created = await tx.codeLink.create({
          data: {
            tenantId: ctx.tenantId,
            projectId,
            itemId: f.itemId,
            repositoryId: BigInt(f.repo.id),
            repositoryFullName: f.repo.fullName,
            kind: f.kind,
            branch: f.branch,
            number: f.number,
            title: f.title,
            url: f.url,
            state: f.state,
            source: f.source ?? 'auto',
            lastSeenAt: now,
            stateChangedAt: now,
          },
        });
        rows.set(keyOf(created), created);
        counts.linked++;
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: null,
          action: 'item.code_linked',
          recordType: 'Item',
          recordId: f.itemId,
          correlationId,
          details: { linkId: created.id, source: created.source, kind: f.kind, repository: f.repo.fullName, number: f.number, branch: f.branch },
        });
      }
      for (const l of existing) {
        const p = refreshed.get(l.id);
        if (foundKeys.has(keyOf(l)) || (!p && !repos.some((r) => r.id === Number(l.repositoryId)))) continue;
        if (p) {
          if (await this.refresh(tx, l, { title: p.title, state: pullState(p) }, now)) counts.updated++;
        } else if (l.kind === 'pull' && seenPulls.has(`${l.repositoryId}|${l.number}`)) {
          // Still on GitHub, but its title and branch no longer name the item: a person's link stays as it is.
        } else if (l.kind === 'branch' && l.state === 'active' && !seenBranches.has(`${l.repositoryId}|${l.branch}`)) {
          if (await this.refresh(tx, l, { state: 'deleted' }, now)) counts.updated++;
        }
      }
      if (mapping) await tx.gitHubProjectMapping.update({ where: { id: mapping.id }, data: { codeScannedAt: now } });
      if (issues) await tx.toolMapping.updateMany({ where: { id: issues.id }, data: { codeScannedAt: now, updatedAt: issues.updatedAt } });
    });
    const ci = await this.readCi(ctx, projectId, settings.installationId, heads, now);
    return { repositories: repos.map((r) => r.fullName), ...counts, ci, scannedAt: now };
  }

  /** The pull requests GitHub shows on the issues of the project's Epics, Features and stories. */
  private async linkedToIssues(ctx: TenantContext, projectId: string, repositoryId: string, installationId: number, allowed: Repo[]) {
    const repo = allowed.find((r) => String(r.id) === repositoryId);
    if (!repo) return [];
    const refs = await this.db.withTenant(ctx, (tx) =>
      tx.externalReference.findMany({ where: { projectId, system: 'github_issues', externalProject: repositoryId, missing: false }, select: { itemId: true, externalId: true } }),
    );
    if (!refs.length) return [];
    const items = new Map(refs.map((r) => [Number(r.externalId), r.itemId]));
    const out: (Found & { headSha?: string })[] = [];
    for (const issue of await this.github.issues(installationId, repo.fullName, [...items.keys()], { pulls: true })) {
      for (const { repositoryId: id, pull: p } of issue.pulls) {
        const of = allowed.find((r) => r.id === id);
        if (!of || PLATFORM_BRANCH.test(p.branch)) continue;
        out.push({ source: 'issue', itemId: items.get(issue.number)!, repo: of, kind: 'pull', branch: p.branch, number: p.number, title: p.title, url: p.url, state: pullState(p), headSha: p.headSha });
      }
    }
    return out;
  }

  /**
   * US-1405: the CI result of open and merged pull requests, from GitHub
   * checks (read only, decision Q1 A). A commit is read again while its
   * checks run, or once the pull request has a new head commit. Without the
   * App's "Checks: read" permission the results stay unknown and the search
   * goes on.
   */
  private async readCi(ctx: TenantContext, projectId: string, installationId: number, heads: Map<string, string>, now: Date) {
    const links = await this.db.withTenant(ctx, (tx) =>
      tx.codeLink.findMany({
        where: { projectId, kind: 'pull', dismissedAt: null, state: { in: ['open', 'merged'] } },
        orderBy: { stateChangedAt: 'desc' },
        select: { id: true, repositoryId: true, repositoryFullName: true, number: true, ciState: true, ciSha: true },
      }),
    );
    // One read per commit, even when the pull request links several items.
    const due = new Map<string, { repo: string; sha: string; ids: string[] }>();
    for (const l of links) {
      const sha = heads.get(`${l.repositoryId}|${l.number}`);
      if (!sha || (l.ciSha === sha && l.ciState !== null && l.ciState !== 'running')) continue;
      const key = `${l.repositoryFullName}|${sha}`;
      const entry = due.get(key) ?? (due.size < CI_LIMIT ? { repo: l.repositoryFullName, sha, ids: [] } : undefined);
      if (!entry) continue;
      entry.ids.push(l.id);
      due.set(key, entry);
    }
    const results: { ids: string[]; sha: string; state: CiState }[] = [];
    for (const { repo, sha, ids } of due.values()) {
      try {
        results.push({ ids, sha, state: await this.github.checks(installationId, repo, sha) });
      } catch (e) {
        if (e instanceof GitHubError && e.code === 'GITHUB_NO_ACCESS') {
          this.logger.warn('GitHub refused the check runs: the App needs the "Checks: read" permission.');
          break;
        }
        if (e instanceof GitHubError && e.code === 'GITHUB_NOT_FOUND') continue;
        throw e;
      }
    }
    if (results.length) {
      await this.db.withTenant(ctx, async (tx) => {
        for (const r of results) await tx.codeLink.updateMany({ where: { id: { in: r.ids } }, data: { ciState: r.state, ciSha: r.sha, ciCheckedAt: now } });
      });
    }
    return results.length;
  }

  /** Writes what changed; the state's time moves only when the state does. */
  private async refresh(tx: Tx, row: LinkRow & { title?: string | null; url?: string }, next: { title?: string | null; branch?: string; url?: string; state: string }, now: Date) {
    const changed = next.state !== row.state || (next.title !== undefined && next.title !== row.title) || (next.branch !== undefined && next.branch !== row.branch);
    await tx.codeLink.update({
      where: { id: row.id },
      data: {
        ...(next.title !== undefined ? { title: next.title } : {}),
        ...(next.branch !== undefined && row.kind === 'pull' ? { branch: next.branch } : {}),
        ...(next.url !== undefined ? { url: next.url } : {}),
        state: next.state,
        lastSeenAt: now,
        ...(next.state !== row.state ? { stateChangedAt: now } : {}),
      },
    });
    return changed;
  }

  // ----- the item page (US-707, US-708) -----

  /** Who may add or remove a link: developers and DevOps engineers, the item's writers, project admins. */
  private canLink(facts: PermissionFacts, stage: Stage) {
    if (facts.supportAccess || !decide(facts, 'view', stage).allowed) return false;
    return facts.roles.includes('developer') || facts.roles.includes('devops_engineer') || decide(facts, 'edit', stage).allowed || facts.projectAdmin;
  }

  async forItem(ctx: TenantContext, projectId: string, itemId: string) {
    const facts = await this.permissions.assertProject(ctx, projectId, 'view');
    return this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, code: true, stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      const [mapping, issues, links] = await Promise.all([
        tx.gitHubProjectMapping.findFirst({ where: { projectId }, select: { repositoryFullName: true, codeRepositories: true, codeScannedAt: true, connection: { select: { status: true } } } }),
        tx.toolMapping.findFirst({ where: { projectId, ...ISSUES }, select: { externalProjectName: true, codeScannedAt: true, connection: { select: { status: true } } } }),
        tx.codeLink.findMany({ where: { itemId, dismissedAt: null }, orderBy: [{ kind: 'desc' }, { stateChangedAt: 'desc' }] }),
      ]);
      const mapped = mapping?.connection.status === 'active' || issues?.connection.status === 'active';
      const repositories = [...(mapping ? [mapping.repositoryFullName, ...((mapping.codeRepositories as unknown as Repo[]) ?? []).map((r) => r.fullName)] : []), ...(issues ? [issues.externalProjectName] : [])];
      return {
        mapped,
        code: item.code,
        repositories: [...new Set(repositories)],
        scannedAt: mapping?.codeScannedAt ?? issues?.codeScannedAt ?? null,
        links: links.map(present),
        canLink: mapped && this.canLink(facts, item.stage as Stage),
      };
    });
  }

  /** US-707 manual link: the address of a pull request or branch in one of the company's repositories. */
  async add(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(linkInput, raw);
    const facts = await this.permissions.assertProject(ctx, projectId, 'view');
    const item = await this.db.withTenant(ctx, (tx) => tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, stage: true } }));
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
    if (!this.canLink(facts, item.stage as Stage)) throw new ForbiddenException({ code: 'ROLE_NOT_ALLOWED' });
    let settings: GitHubSettings;
    try {
      ({ settings } = await this.home(ctx, projectId));
    } catch (e) {
      if (e instanceof SyncError) throw new ConflictException({ code: e.code });
      throw e;
    }

    const target = this.parseUrl(input.url);
    if (!target) throw new BadRequestException({ code: 'CODE_LINK_URL_INVALID' });
    const repo = settings.repositories.find((r) => r.fullName.toLowerCase() === target.repo.toLowerCase());
    if (!repo) throw new BadRequestException({ code: 'GITHUB_REPOSITORY_NOT_ALLOWED' });

    let found: Omit<Found, 'itemId'>;
    try {
      if (target.number !== undefined) {
        const p = await this.github.pull(settings.installationId, repo.fullName, target.number);
        if (!p) throw new NotFoundException({ code: 'CODE_LINK_NOT_FOUND' });
        found = { repo, kind: 'pull', branch: p.branch, number: p.number, title: p.title, url: p.url, state: pullState(p) };
      } else {
        const head = await this.github.branchHead(settings.installationId, repo.fullName, target.branch!);
        if (!head) throw new NotFoundException({ code: 'CODE_LINK_NOT_FOUND' });
        found = { repo, kind: 'branch', branch: target.branch!, number: null, title: null, url: this.branchUrl(repo.fullName, target.branch!), state: 'active' };
      }
    } catch (e) {
      if (e instanceof NotFoundException) throw e;
      return gitHubFailure(e);
    }

    const now = new Date();
    return this.db.withTenant(ctx, async (tx) => {
      const where = found.kind === 'pull' ? { itemId, repositoryId: BigInt(repo.id), kind: 'pull', number: found.number } : { itemId, repositoryId: BigInt(repo.id), kind: 'branch', branch: found.branch };
      const before = await tx.codeLink.findFirst({ where });
      if (before && !before.dismissedAt) throw new ConflictException({ code: 'CODE_LINK_EXISTS' });
      const data = { repositoryFullName: repo.fullName, branch: found.branch, title: found.title, url: found.url, state: found.state, source: 'manual', lastSeenAt: now, dismissedAt: null, dismissedById: null, createdById: ctx.userId };
      const saved = before
        ? await tx.codeLink.update({ where: { id: before.id }, data: { ...data, ...(before.state !== found.state ? { stateChangedAt: now } : {}) } })
        : await tx.codeLink.create({ data: { ...data, tenantId: ctx.tenantId, projectId, itemId, repositoryId: BigInt(repo.id), kind: found.kind, number: found.number, stateChangedAt: now } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.code_linked',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { linkId: saved.id, source: 'manual', kind: found.kind, repository: repo.fullName, number: found.number, branch: found.branch },
      });
      return present(saved);
    });
  }

  /** Removes a link (found or added); a search does not bring it back. */
  async remove(ctx: TenantContext, projectId: string, itemId: string, linkId: string) {
    const facts = await this.permissions.assertProject(ctx, projectId, 'view');
    await this.db.withTenant(ctx, async (tx) => {
      const link = await tx.codeLink.findFirst({ where: { id: linkId, itemId, projectId, dismissedAt: null }, include: { item: { select: { stage: true } } } });
      if (!link) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (!this.canLink(facts, link.item.stage as Stage)) throw new ForbiddenException({ code: 'ROLE_NOT_ALLOWED' });
      await tx.codeLink.update({ where: { id: link.id }, data: { dismissedAt: new Date(), dismissedById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.code_unlinked',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { linkId: link.id, source: link.source, kind: link.kind, repository: link.repositoryFullName, number: link.number, branch: link.branch },
      });
    });
  }

  // ----- the project's code repositories (project admin, US-707) -----

  async saveRepositories(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(repositoriesInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    let settings: GitHubSettings;
    let mappingId: string;
    try {
      const home = await this.home(ctx, projectId);
      if (!home.mapping) throw new SyncError('GITHUB_NOT_MAPPED', 'The project has no GitHub repository.', false);
      settings = home.settings;
      mappingId = home.mapping.id;
    } catch (e) {
      if (e instanceof SyncError) throw new ConflictException({ code: e.code });
      throw e;
    }
    const ids = [...new Set(input.repositoryIds)];
    const chosen = settings.repositories.filter((r) => ids.includes(r.id)).map((r) => ({ id: r.id, fullName: r.fullName }));
    if (chosen.length !== ids.length) throw new BadRequestException({ code: 'GITHUB_REPOSITORY_NOT_ALLOWED' });
    await this.db.withTenant(ctx, async (tx) => {
      const before = await tx.gitHubProjectMapping.findUniqueOrThrow({ where: { id: mappingId }, select: { codeRepositories: true } });
      await tx.gitHubProjectMapping.update({ where: { id: mappingId }, data: { codeRepositories: chosen, updatedById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.code_repositories_changed',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { before: ((before.codeRepositories as unknown as Repo[]) ?? []).map((r) => r.fullName), after: chosen.map((r) => r.fullName) },
      });
      await enqueueSyncJob(tx, ctx.tenantId, { projectId, kind: 'scan_code', dedupeKey: `gh-scan:${projectId}`, createdById: ctx.userId });
    });
    return { codeRepositories: chosen };
  }

  // ----- addresses -----

  private branchUrl(repo: string, branch: string) {
    return `${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/${repo}/tree/${branch.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** https://github.com/owner/repo/pull/12 or https://github.com/owner/repo/tree/feature/us-0012 */
  private parseUrl(raw: string): { repo: string; number?: number; branch?: string } | null {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const web = new URL(this.config.GITHUB_WEB_URL);
    if (url.protocol !== 'https:' || url.host !== web.host) return null;
    const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
    if (parts.length < 4) return null;
    const repo = `${parts[0]}/${parts[1]}`;
    if (parts[2] === 'pull' && /^\d{1,9}$/.test(parts[3]!)) return { repo, number: Number(parts[3]) };
    if (parts[2] === 'tree') {
      const branch = parts.slice(3).join('/');
      return branch.length <= 250 ? { repo, branch } : null;
    }
    return null;
  }
}

/** What the screens show of a link. */
export function present(l: {
  id: string;
  kind: string;
  repositoryFullName: string;
  branch: string;
  number: number | null;
  title: string | null;
  url: string;
  state: string;
  source: string;
  ciState?: string | null;
  stateChangedAt: Date;
  lastSeenAt: Date;
}) {
  return {
    id: l.id,
    kind: l.kind as 'pull' | 'branch',
    repository: l.repositoryFullName,
    branch: l.branch,
    number: l.number,
    title: l.title,
    url: l.url,
    state: l.state,
    source: l.source as Source | 'manual',
    /** US-1405: passed, failed, running, none (no checks), or null when not read yet. */
    ci: l.kind === 'pull' ? ((l.ciState ?? null) as CiState | null) : null,
    stateChangedAt: l.stateChangedAt,
    lastSeenAt: l.lastSeenAt,
  };
}
