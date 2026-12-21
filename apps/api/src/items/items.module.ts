import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { FormsController } from '../forms/forms.controller.js';
import { ListsService } from '../forms/lists.service.js';
import { CommentsService } from './comments.service.js';
import { ItemMovesService } from './item-moves.service.js';
import { NotificationsController } from './notifications.controller.js';
import { ItemsController } from './items.controller.js';
import { ItemsService } from './items.service.js';

@Module({
  imports: [ApprovalsModule],
  controllers: [ItemsController, FormsController, NotificationsController],
  providers: [ItemsService, ItemMovesService, CommentsService, ListsService],
  exports: [ItemsService, ItemMovesService],
})
export class ItemsModule {}
