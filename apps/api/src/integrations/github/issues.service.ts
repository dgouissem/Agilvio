import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb } from '../../db/tenant-db.service.js';
import { APP_CONFIG, GITHUB_CLIENT } from '../../tokens.js';
import type { GitHubClient } from './github-client.js';
import { gitHubFailure, GitHubService, manageUrl, type GitHubSettings } from './github.service.js';
import { ISSUES_KIND, stopIssues } from './issues-switch.js';

export interface GitHubIssuesSettings {
  installationId: number;
  account: string;
  /** The account's address on GitHub. */
  site: string;
  /** The boards may be used too. */
  boards: boolean;
}

/**
 * US-2001: GitHub Issues as a project tool, on the GitHub connection the
 * company already has. It needs two more permissions than publishing
 * documents: issues, and the organisation's projects for the boards. An
 * owner accepts them on GitHub; until then nothing else changes.
 */
@Injectable()
export class GitHubIssuesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connection: GitHubService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GITHUB_CLIENT) private readonly github: GitHubClient,
  ) {}

  async state(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.integrationConnection.findMany({ where: { kind: { in: ['github', ISSUES_KIND] }, status: 'active' } });
      const github = rows.find((r) => r.kind === 'github');
      const issues = github && rows.find((r) => r.kind === ISSUES_KIND);
      return {
        on: Boolean(issues),
        /** False: GitHub said the last time that the permission is not there (any more). */
        approved: issues ? issues.lastTestOk !== false : null,
        boards: issues ? (issues.settings as unknown as GitHubIssuesSettings).boards : null,
        approveUrl: github ? manageUrl(this.config.GITHUB_WEB_URL, github.settings as unknown as GitHubSettings) : null,
      };
    });
  }

  /** Asks GitHub what was approved. Also the test of the connection once it is on. */
  async turnOn(ctx: TenantContext) {
    const { settings: github } = await this.connection.target(ctx);
    const { permissions } = await this.github.installation(github.installationId).catch(gitHubFailure);
    const approved = permissions.issues === 'write';
    const settings: GitHubIssuesSettings = {
      installationId: github.installationId,
      account: github.account,
      site: `${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/${encodeURIComponent(github.account)}`,
      // GitHub gives apps no way to a personal account's boards.
      boards: github.accountType === 'Organization' && permissions.organization_projects === 'write',
    };
    await this.db.withTenant(ctx, async (tx) => {
      const existing = await tx.integrationConnection.findFirst({ where: { kind: ISSUES_KIND } });
      const isOn = existing?.status === 'active';
      // Not approved: it stays off. Taken back later: it stays on and asks for attention, so nothing that waits is lost.
      if (!approved && !isOn) return;
      const data = {
        status: 'active',
        settings: settings as object,
        updatedById: ctx.userId,
        lastTestedAt: new Date(),
        lastTestOk: approved,
        lastTestMessage: approved ? null : 'The permission for issues is not approved on GitHub.',
      };
      const saved = existing
        ? await tx.integrationConnection.update({ where: { id: existing.id }, data })
        : await tx.integrationConnection.create({ data: { ...data, tenantId: ctx.tenantId, kind: ISSUES_KIND, createdById: ctx.userId } }).catch((e: unknown) => {
            // Two admins at the same moment.
            if ((e as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'CONFLICT' });
            throw e;
          });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: isOn ? 'integration.tested' : 'integration.connected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        details: { kind: ISSUES_KIND, account: github.account, issues: approved, boards: settings.boards, ...(isOn ? { ok: approved } : {}) },
      });
    });
    return { ...(await this.state(ctx)), approved };
  }

  async turnOff(ctx: TenantContext) {
    const stopped = await this.db.withTenant(ctx, (tx) => stopIssues(tx, this.audit, ctx));
    if (!stopped) throw new NotFoundException({ code: 'NOT_CONNECTED' });
    return this.state(ctx);
  }

  /** The installation, with the repositories the company allows, while GitHub Issues is on. */
  async target(ctx: TenantContext) {
    const { settings: github } = await this.connection.target(ctx);
    const row = await this.db.withTenant(ctx, (tx) => tx.integrationConnection.findFirst({ where: { kind: ISSUES_KIND, status: 'active' }, select: { settings: true } }));
    if (!row) throw new ConflictException({ code: 'NOT_CONNECTED' });
    return { github, issues: row.settings as unknown as GitHubIssuesSettings };
  }
}
