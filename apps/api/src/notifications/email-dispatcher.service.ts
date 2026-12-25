import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { AppConfig } from '../config.js';
import { PrismaService } from '../db/prisma.service.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { APP_CONFIG, MAILER } from '../tokens.js';
import { APPROVAL_NEEDED, TOOL_NAMES, toolsOfEdits } from '../integrations/project-tools/tools.js';
import { renderEmail, type Lang, type NotificationKind } from './email-templates.js';
import type { Email, Mailer } from './mailer.js';

const BATCH = 200;

/**
 * Sends notifications by email (US-315), in each reader's language, unless
 * they turned that kind off (US-316). A notification is claimed before its
 * email leaves, and the database refuses to send it twice, so each event
 * sends at most once even if two API instances run the job.
 */
@Injectable()
export class EmailDispatcherService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EmailDispatcherService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    const minutes = this.config.EMAIL_NOTIFICATION_MINUTES;
    if (!minutes) return;
    this.timer = setInterval(() => {
      this.run().catch((e: unknown) => this.logger.error(`notification emails failed: ${String(e)}`));
    }, minutes * 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Sends what is waiting in every company; returns how many emails left. */
  async run() {
    if (this.running) return 0;
    this.running = true;
    try {
      const companies = await this.prisma.$queryRaw<{ id: string }[]>`SELECT app.company_ids() AS id`;
      let sent = 0;
      for (const { id } of companies) sent += await this.runCompany(id);
      return sent;
    } finally {
      this.running = false;
    }
  }

  private async runCompany(tenantId: string) {
    const claimed = await this.claim(tenantId);
    let sent = 0;
    for (const { id, email } of claimed) {
      let ok = true;
      try {
        await this.mailer.send(email);
        sent++;
      } catch (e) {
        ok = false;
        this.logger.warn(`notification email ${id} failed: ${String(e)}`);
      }
      await this.db.withTenant({ tenantId }, (tx) =>
        tx.notification.update({ where: { id }, data: ok ? { emailState: 'sent', emailedAt: new Date() } : { emailState: 'failed' } }),
      );
    }
    return sent;
  }

  /**
   * Marks waiting notifications as sending (or skipped, when the person
   * turned that email off or left the company) and builds their emails.
   */
  private claim(tenantId: string) {
    return this.db.withTenant({ tenantId }, async (tx) => {
      const rows = await tx.notification.findMany({ where: { emailState: 'pending' }, orderBy: { createdAt: 'asc' }, take: BATCH });
      if (!rows.length) return [];
      const userIds = [...new Set(rows.flatMap((r) => [r.userId, r.actorId]))];
      const [users, members, prefs, items, comments, reviews, settings] = await Promise.all([
        tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, displayName: true, preferredLanguage: true } }),
        tx.tenantMembership.findMany({ where: { userId: { in: userIds }, status: 'active' }, select: { userId: true } }),
        tx.notificationPreference.findMany({ where: { userId: { in: userIds }, email: false } }),
        tx.item.findMany({ where: { id: { in: rows.flatMap((r) => (r.itemId ? [r.itemId] : [])) } }, select: { id: true, projectId: true, code: true, title: true } }),
        tx.comment.findMany({ where: { id: { in: rows.flatMap((r) => (r.commentId ? [r.commentId] : [])) } }, select: { id: true, body: true } }),
        tx.review.findMany({
          where: { status: 'pending', kind: 'approver', userId: { in: userIds }, itemId: { in: rows.flatMap((r) => (r.itemId ? [r.itemId] : [])) } },
          select: { userId: true, itemId: true, dueAt: true },
        }),
        tx.tenantSettings.findUnique({ where: { tenantId }, select: { productName: true, defaultLanguage: true } }),
      ]);
      const tools = await toolsOfEdits(tx, rows);
      const userById = new Map(users.map((u) => [u.id, u]));
      const active = new Set(members.map((m) => m.userId));
      const off = new Set(prefs.map((p) => `${p.userId}:${p.kind}`));
      const itemById = new Map(items.map((i) => [i.id, i]));
      const commentById = new Map(comments.map((c) => [c.id, c]));
      const origin = this.config.WEB_ORIGIN.replace(/\/$/, '');

      const out: { id: string; email: Email }[] = [];
      const skipped: string[] = [];
      for (const r of rows) {
        const reader = userById.get(r.userId);
        const item = r.itemId ? itemById.get(r.itemId) : undefined;
        const about = r.kind === APPROVAL_NEEDED;
        if (!reader || !(item || about) || !active.has(r.userId) || off.has(`${r.userId}:${r.kind}`)) {
          skipped.push(r.id);
          continue;
        }
        const lang: Lang = reader.preferredLanguage ?? settings?.defaultLanguage ?? 'en';
        const comment = r.commentId ? commentById.get(r.commentId) : undefined;
        const review = reviews.find((v) => v.userId === r.userId && v.itemId === r.itemId);
        const email = renderEmail(
          {
            kind: r.kind as NotificationKind,
            lang,
            productName: settings?.productName ?? 'Delivery Platform (pilot)',
            actor: userById.get(r.actorId)?.displayName ?? '',
            code: item?.code ?? '',
            title: item?.title ?? '',
            link: item ? `${origin}/projects/${item.projectId}/items/${item.id}${r.commentId ? `?comment=${r.commentId}` : ''}` : `${origin}/settings`,
            settingsLink: `${origin}/notification-settings`,
            excerpt: comment ? comment.body.slice(0, 300) : null,
            dueAt: review?.dueAt ?? null,
            tool: about ? TOOL_NAMES.jira : item && tools.has(item.id) ? TOOL_NAMES[tools.get(item.id)!] : null,
          },
          reader.email,
        );
        out.push({ id: r.id, email });
      }
      if (skipped.length) await tx.notification.updateMany({ where: { id: { in: skipped }, emailState: 'pending' }, data: { emailState: 'skipped' } });
      // Claim: only rows still waiting are taken, so a second sender gets none.
      const taken: typeof out = [];
      for (const o of out) {
        const claimed = await tx.notification.updateMany({ where: { id: o.id, emailState: 'pending' }, data: { emailState: 'sending' } });
        if (claimed.count) taken.push(o);
      }
      return taken;
    });
  }
}
