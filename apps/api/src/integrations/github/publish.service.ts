import { randomBytes } from 'node:crypto';
import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { decide, type Stage } from '../../access/permissions.js';
import { AuditService } from '../../audit/audit.service.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { copilotFiles, PROMPTS_DIR, type PromptLibrary } from '../../ai/prompts.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { ExportsService } from '../../exports/exports.service.js';
import type { ExportInput, Language } from '../../exports/model.js';
import { LATEST_TEMPLATE } from '../../exports/templates/index.js';
import { releaseName, releaseSlug, renderReleaseNotes } from '../../exports/release-notes.js';
import { renderTestCases } from '../../exports/test-cases.js';
import { approvedData, criteriaOf } from '../../forms/derived-options.js';
import { ListsService } from '../../forms/lists.service.js';
import { APP_CONFIG, GITHUB_CLIENT, PROMPT_LIBRARY } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { GitHubError, type GitHubClient, type GitHubFile, type GitHubPull } from './github-client.js';
import { GitHubService, STAGE_FOLDERS, type GitHubSettings } from './github.service.js';
import { inLanguage } from '../../i18n/languages.js';

const SYSTEM = 'github';
export const PUBLISH_METHODS = ['pull_request', 'direct'] as const;
export type PublishMethod = (typeof PUBLISH_METHODS)[number];
/** The branch name the platform owns for one item (pull request method). */
export const itemBranch = (code: string) => `delivery-platform/${code.toLowerCase()}`;
const PROMPTS_BRANCH = 'delivery-platform/ai-files';
/** US-1605: an approved release's documents go to <folder>/12-releases/<release name>/. */
export const RELEASE_FOLDER = STAGE_FOLDERS.acceptance_release;
const RELEASE_STAGE = 'acceptance_release';

const methodInput = z.object({ method: z.enum(PUBLISH_METHODS) });

/** Where a project's AI files go (US-705). Coding tools read the .github ones; the master prompts sit with the project's documents. */
export function promptFiles(library: PromptLibrary, folder: string): GitHubFile[] {
  const files: GitHubFile[] = [];
  for (const [name, content] of Object.entries(copilotFiles(library))) {
    files.push({ path: name === 'copilot-instructions.md' ? '.github/copilot-instructions.md' : `.github/prompts/${name}`, content });
  }
  for (const p of library.all().filter((x) => library.latest(x.id) === x)) {
    files.push({ path: `${folder}/ai-prompts/${p.id}.md`, content: readFileSync(join(PROMPTS_DIR, p.id, `v${p.version}.md`), 'utf8') });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * F7.2 Publishing approved documents to GitHub (US-703 to US-706). Each
 * approval queues a background job (the F6.4 sync jobs, so failures show
 * with a retry); the job writes the item's approved version as Markdown,
 * in the release 1 export layout, to the project's folder: through a pull
 * request by default, or straight to the branch (decision Q4, a company
 * setting). One file per item, so a new approval updates the same file and
 * the older version stays in Git history. Writing the same version again
 * changes nothing.
 */
@Injectable()
export class GitHubPublishService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly exports: ExportsService,
    private readonly lists: ListsService,
    private readonly connection: GitHubService,
    @Inject(GITHUB_CLIENT) private readonly github: GitHubClient,
    @Inject(PROMPT_LIBRARY) private readonly prompts: PromptLibrary,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ----- the company setting (decision Q4) -----

  async setMethod(ctx: TenantContext, raw: unknown) {
    const r = methodInput.safeParse(raw);
    if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
    const { row, settings } = await this.connection.target(ctx);
    const before = methodOf(settings);
    await this.db.withTenant(ctx, async (tx) => {
      await tx.integrationConnection.update({ where: { id: row.id }, data: { settings: { ...settings, publishMethod: r.data.method } as object, updatedById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.publish_method_changed',
        recordType: 'IntegrationConnection',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { kind: 'github', before, after: r.data.method },
      });
    });
    return this.connection.connection(ctx);
  }

  // ----- US-703/US-704: queued on approval -----

  /** Called in the approval's own transaction: queues the publish when the project has a home on GitHub. */
  async onApproved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string }, version: number) {
    if (!(await this.ready(tx, item.projectId))) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'publish_github',
      dedupeKey: `gh:${item.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  private async ready(tx: Tx, projectId: string) {
    const mapping = await tx.gitHubProjectMapping.findFirst({ where: { projectId }, select: { connection: { select: { status: true } } } });
    return mapping?.connection.status === 'active';
  }

  /** The sync job handler for publish_github: safe to run twice (US-611). */
  async publish(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { mapping, settings } = await this.home(ctx, job.projectId);
    const doc = await this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true, title: true, ownerId: true, stage: true } });
      if (!item) return null;
      const version = await tx.itemVersion.findFirst({ where: { itemId: item.id, status: 'approved' }, orderBy: { number: 'desc' } });
      if (!version) return { item, version: null, content: '', extra: null };
      const [project, tenant] = await Promise.all([
        tx.project.findUniqueOrThrow({ where: { id: job.projectId }, select: { key: true, name: true, language: true } }),
        tx.tenantSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { productName: true, defaultLanguage: true } }),
      ]);
      const language: Language = project.language ?? tenant?.defaultLanguage ?? version.contentLanguage;
      const described = await this.exports.describe(tx, item, item.stage as Stage, version, await this.lists.read(tx));
      // Fixed inputs only (no "now"), so the same version always gives the same file (US-704).
      const input: ExportInput = {
        scope: 'item',
        stage: item.stage as Stage,
        language,
        approvedOnly: true,
        project: { key: project.key, name: project.name },
        exportedAt: version.decidedAt ?? version.createdAt,
        exportedBy: tenant?.productName ?? 'Delivery Platform (pilot)',
        items: [described],
      };
      // US-1207: a test strategy also publishes its Feature's TEST_CASES.md, in the same commit.
      const extra = item.stage === 'test_strategy' ? await testCasesFile(tx, job.projectId, item, version, language) : null;
      // US-1605: a release also publishes its RELEASE_NOTES.md.
      const notes = item.stage === RELEASE_STAGE ? await releaseNotesFile(tx, job.projectId, item, version, language) : null;
      return { item, version, content: LATEST_TEMPLATE.render(input, LATEST_TEMPLATE), extra, notes };
    });
    if (!doc) throw new SyncError('NO_ITEM', 'The item no longer exists.', false);
    // Reopened and not approved again: nothing is published, the last approved file stays.
    if (!doc.version) return { skipped: 'not_approved' };

    const stageFolder = STAGE_FOLDERS[doc.item.stage as keyof typeof STAGE_FOLDERS] as string | undefined;
    const releaseFolder = doc.notes ? `${mapping.folder}/${RELEASE_FOLDER}/${doc.notes.slug}` : null;
    if (!stageFolder && !releaseFolder) return { skipped: 'no_stage_folder' };
    const path = releaseFolder ? `${releaseFolder}/ACCEPTANCE_AND_RELEASE.md` : `${mapping.folder}/${stageFolder}/${doc.item.code}.md`;
    const files: GitHubFile[] = [{ path, content: doc.content }];
    if (doc.extra) files.push({ path: `${mapping.folder}/${doc.extra.file}`, content: doc.extra.content });
    if (doc.notes) files.push({ path: `${releaseFolder}/RELEASE_NOTES.md`, content: doc.notes.content });
    const method = methodOf(settings);
    const write = await this.write(settings.installationId, mapping.repositoryFullName, mapping.branch, method, {
      branch: itemBranch(doc.item.code),
      files,
      message: `${doc.item.code} v${doc.version.number}: ${oneLine(doc.item.title)} (approved)`,
      pullTitle: `${doc.item.code} v${doc.version.number}: ${oneLine(doc.item.title)}`,
      pullBody: [
        `Approved version ${doc.version.number} of ${doc.item.code}, published by the platform.`,
        '',
        `Item: ${this.config.WEB_ORIGIN.replace(/\/$/, '')}/projects/${job.projectId}/items/${doc.item.id}`,
        '',
        'Merge to keep the approved text in the repository. The text is changed on the platform, not here.',
      ].join('\n'),
    });
    // US-1606: a draft GitHub release with the notes; a person publishes it on GitHub.
    const release = doc.notes ? await this.draftRelease(settings.installationId, mapping.repositoryFullName, mapping.branch, doc.notes) : null;
    const url = `${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/${mapping.repositoryFullName}/blob/${mapping.branch.split('/').map(encodeURIComponent).join('/')}/${path.split('/').map(encodeURIComponent).join('/')}`;

    await this.db.withTenant(ctx, async (tx) => {
      const existing = await tx.externalReference.findFirst({ where: { itemId: doc.item.id, system: SYSTEM } });
      const data = {
        externalId: path,
        externalProject: mapping.repositoryFullName,
        url,
        sentVersion: doc.version!.number,
        sentAt: new Date(),
        ghMethod: method,
        ghBranch: write.branch,
        ghCommit: write.commit,
        ghPullNumber: write.pull?.number ?? null,
        ghPullUrl: write.pull?.url ?? null,
        ghPullState: write.pull ? (write.pull.merged ? 'merged' : write.pull.state) : null,
        ...(release ? { ghReleaseId: BigInt(release.id), ghReleaseUrl: release.url, ghReleaseTag: release.tagName } : {}),
      };
      if (existing) await tx.externalReference.update({ where: { id: existing.id }, data });
      else await tx.externalReference.create({ data: { ...data, tenantId: ctx.tenantId, projectId: job.projectId, itemId: doc.item.id, system: SYSTEM } });
      if (write.changed) {
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'item.published_to_github',
          recordType: 'Item',
          recordId: doc.item.id,
          correlationId: ctx.correlationId,
          details: { version: doc.version!.number, repository: mapping.repositoryFullName, path, method, branch: write.branch, commit: write.commit, pull: write.pull?.number ?? null },
        });
      }
      if (release?.created) {
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'release.github_draft_created',
          recordType: 'Item',
          recordId: doc.item.id,
          correlationId: ctx.correlationId,
          details: { version: doc.version!.number, repository: mapping.repositoryFullName, tag: release.tagName, releaseId: release.id },
        });
      }
    });
    return { path, version: doc.version.number, method, changed: write.changed, commit: write.commit, pull: write.pull?.url ?? null, ...(release ? { release: release.url } : {}) };
  }

  /**
   * US-1606: the release's draft on GitHub, made once. The one recorded, or
   * one GitHub already has with the tag (a stop before it was recorded), is
   * kept; the platform never edits or publishes it.
   */
  private async draftRelease(installationId: number, repo: string, target: string, notes: { slug: string; name: string; content: string }) {
    const tag = notes.slug;
    const existing = (await this.github.releases(installationId, repo)).find((r) => r.tagName === tag);
    if (existing) return { ...existing, created: false };
    const made = await this.github.createDraftRelease(installationId, repo, { tag, name: notes.name, body: notes.content, target });
    return { ...made, created: true };
  }

  /**
   * Publishes the items approved before the project had a home on GitHub
   * (or whose last publish is older than their approved version). Items
   * already up to date are left alone.
   */
  async publishAll(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      if (!(await this.ready(tx, projectId))) throw new ConflictException({ code: 'GITHUB_NOT_MAPPED' });
      const approved = await tx.itemVersion.groupBy({ by: ['itemId'], where: { status: 'approved', item: { projectId } }, _max: { number: true } });
      const refs = await tx.externalReference.findMany({ where: { projectId, system: SYSTEM }, select: { itemId: true, sentVersion: true } });
      const sent = new Map(refs.map((r) => [r.itemId, r.sentVersion ?? 0]));
      let queued = 0;
      for (const a of approved) {
        const version = a._max.number!;
        if ((sent.get(a.itemId) ?? 0) >= version) continue;
        await enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId: a.itemId, kind: 'publish_github', dedupeKey: `gh:${a.itemId}:v${version}`, payload: { version }, createdById: ctx.userId });
        queued++;
      }
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.github_publish_all',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { queued, approved: approved.length },
      });
      return { queued, upToDate: approved.length - queued };
    });
  }

  // ----- US-705: the AI files -----

  /** Queues the AI files of a project that asked for them. */
  async queuePrompts(tx: Tx, ctx: TenantContext, projectId: string) {
    return enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId: null, kind: 'publish_prompts', dedupeKey: `gh-prompts:${projectId}`, payload: {}, createdById: ctx.userId });
  }

  async publishPromptsNow(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const mapping = await tx.gitHubProjectMapping.findFirst({ where: { projectId } });
      if (!mapping) throw new ConflictException({ code: 'GITHUB_NOT_MAPPED' });
      if (!mapping.publishPrompts) throw new ConflictException({ code: 'GITHUB_PROMPTS_OFF' });
      const job = await this.queuePrompts(tx, ctx, projectId);
      return { jobId: job.id };
    });
  }

  /** The sync job handler for publish_prompts. */
  async publishPrompts(job: SyncJobRun) {
    const { mapping, settings } = await this.home(job.ctx, job.projectId);
    if (!mapping.publishPrompts) return { skipped: 'prompts_off' };
    const files = promptFiles(this.prompts, mapping.folder);
    const method = methodOf(settings);
    const write = await this.write(settings.installationId, mapping.repositoryFullName, mapping.branch, method, {
      branch: PROMPTS_BRANCH,
      files,
      message: 'AI instructions from the platform master copy',
      pullTitle: 'AI instructions from the platform master copy',
      pullBody: 'The master prompts and the coding-tool files generated from them (GitHub Copilot reads .github/copilot-instructions.md and .github/prompts). Change them on the platform, not here.',
    });
    await this.db.withTenant(job.ctx, async (tx) => {
      await tx.gitHubProjectMapping.update({ where: { id: mapping.id }, data: { promptsCommit: write.commit, promptsPublishedAt: new Date() } });
      if (write.changed) {
        await this.audit.record(tx, {
          tenantId: job.tenantId,
          actorUserId: job.ctx.userId,
          action: 'project.prompts_published_to_github',
          recordType: 'Project',
          recordId: job.projectId,
          correlationId: job.ctx.correlationId,
          details: { repository: mapping.repositoryFullName, files: files.length, method, branch: write.branch, commit: write.commit, pull: write.pull?.number ?? null },
        });
      }
    });
    return { files: files.length, method, changed: write.changed, pull: write.pull?.url ?? null };
  }

  // ----- F5.6 hand-off, prepare mode (decision Q6) -----

  /** The project has a home on GitHub, so a hand-off package can be put on a branch. */
  async handoffReady(tx: Tx, projectId: string) {
    return this.ready(tx, projectId);
  }

  /**
   * Puts a hand-off package on a new branch of the project's repository,
   * from the project's branch. Nothing else: no pull request, no merge, and
   * no agent is started (a person does that).
   */
  async prepareHandoff(ctx: TenantContext, projectId: string, pkg: { code: string; version: number; fileName: string; content: string }) {
    let home: Awaited<ReturnType<GitHubPublishService['home']>>;
    try {
      home = await this.home(ctx, projectId);
    } catch (e) {
      if (e instanceof SyncError) throw new ConflictException({ code: e.code === 'GITHUB_NOT_MAPPED' ? 'GITHUB_NOT_MAPPED' : 'GITHUB_NOT_CONNECTED' });
      throw e;
    }
    const { mapping, settings } = home;
    const gh = this.github;
    const repo = mapping.repositoryFullName;
    const branch = `agent-handoff/${pkg.code.toLowerCase()}-v${pkg.version}-${randomBytes(3).toString('hex')}`;
    const path = `${mapping.folder}/handoff/${pkg.fileName}`;
    try {
      const baseHead = await gh.branchHead(settings.installationId, repo, mapping.branch);
      if (!baseHead) throw new GitHubError('GITHUB_NOT_FOUND', `The branch ${mapping.branch} does not exist in ${repo}.`, 404);
      const tree = await gh.createTree(settings.installationId, repo, await gh.commitTree(settings.installationId, repo, baseHead), [{ path, content: pkg.content }]);
      const commit = await gh.createCommit(settings.installationId, repo, { message: `${pkg.code} v${pkg.version}: hand-off package`, tree, parent: baseHead });
      await gh.setBranch(settings.installationId, repo, branch, commit, { create: true });
      const web = this.config.GITHUB_WEB_URL.replace(/\/$/, '');
      return { repository: repo, branch, path, commit, url: `${web}/${repo}/tree/${branch.split('/').map(encodeURIComponent).join('/')}` };
    } catch (e) {
      if (e instanceof GitHubError) throw new BadGatewayException({ code: e.code, message: e.message });
      throw e;
    }
  }

  // ----- US-706: what the item page shows -----

  async forItem(ctx: TenantContext, projectId: string, itemId: string) {
    const facts = await this.permissions.assertProject(ctx, projectId, 'view');
    return this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      const [mapping, ref, job, approved] = await Promise.all([
        tx.gitHubProjectMapping.findFirst({ where: { projectId }, select: { repositoryFullName: true, connection: { select: { status: true } } } }),
        tx.externalReference.findFirst({ where: { itemId, system: SYSTEM } }),
        tx.syncJob.findFirst({ where: { itemId, kind: 'publish_github' }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, errorCode: true, errorMessage: true, attempts: true, nextRunAt: true, updatedAt: true } }),
        tx.itemVersion.findFirst({ where: { itemId, status: 'approved' }, orderBy: { number: 'desc' }, select: { number: true } }),
      ]);
      return {
        mapped: Boolean(mapping && mapping.connection.status === 'active'),
        repository: mapping?.repositoryFullName ?? null,
        approvedVersion: approved?.number ?? null,
        published: ref && {
          version: ref.sentVersion,
          path: ref.externalId,
          url: ref.url,
          method: ref.ghMethod,
          publishedAt: ref.sentAt,
          pull: ref.ghPullNumber ? { number: ref.ghPullNumber, url: ref.ghPullUrl, state: ref.ghPullState } : null,
          // US-1606: a release's draft on GitHub.
          release: ref.ghReleaseUrl ? { url: ref.ghReleaseUrl, tag: ref.ghReleaseTag } : null,
        },
        job,
        canRetry: decide(facts, 'administer').allowed,
      };
    });
  }

  // ----- writing -----

  private async home(ctx: TenantContext, projectId: string) {
    const mapping = await this.db.withTenant(ctx, (tx) => tx.gitHubProjectMapping.findFirst({ where: { projectId }, include: { connection: true } }));
    if (!mapping) throw new SyncError('GITHUB_NOT_MAPPED', 'The project has no GitHub repository.', false);
    if (mapping.connection.status !== 'active') throw new SyncError('GITHUB_NOT_CONNECTED', 'GitHub is not connected.', false);
    const settings = mapping.connection.settings as unknown as GitHubSettings;
    if (!settings.repositories.some((r) => r.id === Number(mapping.repositoryId))) {
      throw new SyncError('GITHUB_REPOSITORY_NOT_ALLOWED', `${mapping.repositoryFullName} is no longer one of the company's repositories.`, false);
    }
    return { mapping, settings };
  }

  /**
   * Writes the files as one commit. Direct: on the project's branch.
   * Pull request: on the platform's own branch, with an open pull request
   * into the project's branch. Nothing is written when the files already
   * hold this text.
   */
  private async write(
    installationId: number,
    repo: string,
    base: string,
    method: PublishMethod,
    w: { branch: string; files: GitHubFile[]; message: string; pullTitle: string; pullBody: string },
  ): Promise<{ changed: boolean; branch: string; commit: string; pull: GitHubPull | null }> {
    const gh = this.github;
    const baseHead = await gh.branchHead(installationId, repo, base);
    if (!baseHead) throw new SyncError('GITHUB_NOT_FOUND', `The branch ${base} does not exist in ${repo}.`, false);
    const baseTree = await gh.commitTree(installationId, repo, baseHead);
    const wanted = await gh.createTree(installationId, repo, baseTree, w.files);

    if (method === 'direct') {
      if (wanted === baseTree) return { changed: false, branch: base, commit: baseHead, pull: null };
      const commit = await gh.createCommit(installationId, repo, { message: w.message, tree: wanted, parent: baseHead });
      await gh.setBranch(installationId, repo, base, commit, { create: false });
      return { changed: true, branch: base, commit, pull: null };
    }

    // Pull request. Already on the base branch (merged before): nothing to do.
    let pull = await gh.openPull(installationId, repo, w.branch, base);
    if (wanted === baseTree) return { changed: false, branch: base, commit: baseHead, pull };
    const head = await gh.branchHead(installationId, repo, w.branch);
    if (head && pull) {
      // An open pull request: add a commit to it.
      const headTree = await gh.commitTree(installationId, repo, head);
      const next = await gh.createTree(installationId, repo, headTree, w.files);
      if (next === headTree) return { changed: false, branch: w.branch, commit: head, pull };
      const commit = await gh.createCommit(installationId, repo, { message: w.message, tree: next, parent: head });
      await gh.setBranch(installationId, repo, w.branch, commit, { create: false });
      return { changed: true, branch: w.branch, commit, pull };
    }
    // No open pull request: start the platform's branch again from the base branch.
    const commit = await gh.createCommit(installationId, repo, { message: w.message, tree: wanted, parent: baseHead });
    await gh.setBranch(installationId, repo, w.branch, commit, head ? { create: false, force: true } : { create: true });
    pull = await gh.createPull(installationId, repo, { title: w.pullTitle, body: w.pullBody, branch: w.branch, base });
    return { changed: true, branch: w.branch, commit, pull };
  }
}

export function methodOf(settings: GitHubSettings): PublishMethod {
  return (settings as GitHubSettings & { publishMethod?: PublishMethod }).publishMethod ?? 'pull_request';
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120);

/** US-1207: the Feature's TEST_CASES.md from an approved test strategy version, with the criteria's approved words. */
async function testCasesFile(
  tx: Tx,
  projectId: string,
  item: { code: string; title: string },
  version: { number: number; data: unknown; decidedAt: Date | null; createdAt: Date },
  language: Language,
) {
  const data = (version.data ?? {}) as Record<string, unknown>;
  const featureId = typeof data.feature === 'string' ? data.feature : null;
  const feature = featureId ? await tx.item.findFirst({ where: { id: featureId, projectId }, select: { code: true, title: true } }) : null;
  if (!feature) throw new SyncError('NO_FEATURE', 'The test strategy names no Feature of this project.', false);
  const criteria: Record<string, string> = {};
  for (const story of await approvedData(tx, projectId, 'user_story')) {
    if (story.data.parent_feature !== featureId) continue;
    criteriaOf(story.data).forEach((t, i) => (criteria[`${story.code}/AC-${i + 1}`] = t));
  }
  const content = renderTestCases({
    language,
    labels: inLanguage(LATEST_TEMPLATE.labels, language),
    feature,
    strategy: { code: item.code, title: item.title, version: version.number, approvedAt: version.decidedAt ?? version.createdAt, data },
    criteria,
  });
  return { content, file: `${STAGE_FOLDERS.test_strategy}/${feature.code}/TEST_CASES.md` };
}

/** US-1605: RELEASE_NOTES.md of an approved release, with its Features' titles. */
async function releaseNotesFile(
  tx: Tx,
  projectId: string,
  item: { code: string },
  version: { number: number; data: unknown; decidedAt: Date | null; createdAt: Date },
  language: Language,
) {
  const data = (version.data ?? {}) as Record<string, unknown>;
  const codes = Array.isArray(data.features) ? data.features.filter((c): c is string => typeof c === 'string') : [];
  const found = await tx.item.findMany({ where: { projectId, stage: 'feature', code: { in: codes } }, select: { code: true, title: true } });
  const features = codes.flatMap((c) => found.filter((f) => f.code === c));
  const name = releaseName(data, item.code);
  const content = renderReleaseNotes({
    language,
    labels: inLanguage(LATEST_TEMPLATE.labels, language),
    release: { code: item.code, version: version.number, approvedAt: version.decidedAt ?? version.createdAt, data },
    features,
  });
  return { slug: releaseSlug(name, item.code), name: name.slice(0, 100), content };
}
