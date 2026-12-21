import { Module } from '@nestjs/common';
import { ItemsModule } from '../items/items.module.js';
import { FILE_STORE } from '../tokens.js';
import { AzureFileStore } from './azure-file-store.js';
import { FilesController } from './files.controller.js';
import { FilesService } from './files.service.js';

@Module({
  imports: [ItemsModule],
  controllers: [FilesController],
  providers: [FilesService, { provide: FILE_STORE, useClass: AzureFileStore }],
})
export class FilesModule {}
