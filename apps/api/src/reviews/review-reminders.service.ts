import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { AppConfig } from '../config.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { PrismaService } from '../db/prisma.service.js';
import { APP_CONFIG } from '../tokens.js';

/**
 * US-314: a reviewer who has not decided by the due date gets one reminder,
 * on the next run after the date. Each company is visited in its own
 * context, so row-level security applies as for any request.
 */
@Injectable()
export class ReviewRemindersService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ReviewRemindersService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    const minutes = this.config.REVIEW_REMINDER_MINUTES;
    if (!minutes) return;
    this.timer = setInterval(() => {
      this.run().catch((e: unknown) => this.logger.error(`review reminders failed: ${String(e)}`));
    }, minutes * 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Sends the reminders that are due; returns how many were sent. */
  async run(now = new Date()) {
    const companies = await this.prisma.$queryRaw<{ id: string }[]>`SELECT app.company_ids() AS id`;
    let sent = 0;
    for (const { id: tenantId } of companies) {
      sent += await this.db.withTenant({ tenantId }, async (tx) => {
        const due = await tx.review.findMany({
          where: { kind: 'approver', status: 'pending', remindedAt: null, dueAt: { lt: now } },
          select: { id: true, userId: true, itemId: true },
        });
        if (!due.length) return 0;
        const items = await tx.item.findMany({ where: { id: { in: [...new Set(due.map((d) => d.itemId))] } }, select: { id: true, ownerId: true } });
        const ownerOf = new Map(items.map((i) => [i.id, i.ownerId]));
        await tx.review.updateMany({ where: { id: { in: due.map((d) => d.id) } }, data: { remindedAt: now } });
        await tx.notification.createMany({
          data: due.map((d) => ({ tenantId, userId: d.userId, kind: 'review_reminder', actorId: ownerOf.get(d.itemId)!, itemId: d.itemId })),
        });
        return due.length;
      });
    }
    if (sent) this.logger.log(`sent ${sent} review reminder(s)`);
    return sent;
  }
}
