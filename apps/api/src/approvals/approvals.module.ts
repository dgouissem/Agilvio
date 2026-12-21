import { Module } from '@nestjs/common';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { RulesEditorService } from './rules-editor.service.js';

@Module({
  controllers: [ApprovalsController],
  providers: [ApprovalsService, RulesEditorService],
  exports: [ApprovalsService],
})
export class ApprovalsModule {}
