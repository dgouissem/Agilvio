import { Module } from '@nestjs/common';
import { FormsController } from '../forms/forms.controller.js';
import { ListsService } from '../forms/lists.service.js';
import { ItemsController } from './items.controller.js';
import { ItemsService } from './items.service.js';

@Module({
  controllers: [ItemsController, FormsController],
  providers: [ItemsService, ListsService],
  exports: [ItemsService],
})
export class ItemsModule {}
