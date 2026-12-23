import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { FormsController } from '../forms/forms.controller.js';
import { ListsService } from '../forms/lists.service.js';
import { CommentsService } from './comments.service.js';
import { ItemMovesService } from './item-moves.service.js';
import { NotificationsController } from './notifications.controller.js';
import { ItemsController } from './items.controller.js';
import { ItemsService } from './items.service.js';
import { EmailDispatcherService } from '../notifications/email-dispatcher.service.js';
import { SmtpMailer } from '../notifications/mailer.js';
import type { AppConfig } from '../config.js';
import { APP_CONFIG, LINK_CHECKER, MAILER } from '../tokens.js';
import { FakeLinkChecker, HttpLinkChecker } from './link-checker.js';
import { LinkChecksService } from './link-checks.service.js';
import { ReviewRemindersService } from '../reviews/review-reminders.service.js';
import { ReviewRounds } from '../reviews/review-rounds.js';
import { ReviewsController } from '../reviews/reviews.controller.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { RecordsController } from '../records/records.controller.js';
import { RecordsService } from '../records/records.service.js';
import { TraceController } from '../trace/trace.controller.js';
import { TraceService } from '../trace/trace.service.js';
import { ExportsController } from '../exports/exports.controller.js';
import { ExportsService } from '../exports/exports.service.js';
import { HandoffController } from '../handoff/handoff.controller.js';
import { HandoffService } from '../handoff/handoff.service.js';
import { WorkController } from '../work/work.controller.js';
import { WorkService } from '../work/work.service.js';

@Module({
  imports: [ApprovalsModule, IntegrationsModule],
  controllers: [ItemsController, FormsController, NotificationsController, ReviewsController, RecordsController, WorkController, TraceController, ExportsController, HandoffController],
  providers: [ItemsService, ExportsService, HandoffService, RecordsService, WorkService, TraceService, ItemMovesService, CommentsService, ListsService, ReviewRounds, ReviewsService, ReviewRemindersService, EmailDispatcherService, { provide: MAILER, useClass: SmtpMailer },
    LinkChecksService,
    {
      provide: LINK_CHECKER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (config.LINK_CHECK === 'fake' ? new FakeLinkChecker() : new HttpLinkChecker()),
    },
  ],
  exports: [ItemsService, ItemMovesService, ReviewRemindersService, EmailDispatcherService],
})
export class ItemsModule {}
