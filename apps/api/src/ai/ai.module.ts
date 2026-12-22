import { Global, Module } from '@nestjs/common';
import type { AppConfig } from '../config.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { AI_PROVIDER, APP_CONFIG, PROMPT_LIBRARY } from '../tokens.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiDraftingController } from './drafting/drafting.controller.js';
import { AiDraftingService } from './drafting/drafting.service.js';
import { AiQualityController } from './quality/quality.controller.js';
import { AiQualityService } from './quality/quality.service.js';
import { PromptLibrary } from './prompts.js';
import { createProvider } from './providers/index.js';

/** The AI adapter, prompt library and AIRequest log (F5.1), drafting help (F5.2) and quality checks (F5.3). */
@Global()
@Module({
  imports: [TenancyModule],
  controllers: [AiController, AiDraftingController, AiQualityController],
  providers: [
    AiService,
    AiDraftingService,
    AiQualityService,
    { provide: AI_PROVIDER, useFactory: (config: AppConfig) => createProvider(config), inject: [APP_CONFIG] },
    { provide: PROMPT_LIBRARY, useFactory: () => PromptLibrary.load() },
  ],
  exports: [AiService, AI_PROVIDER, PROMPT_LIBRARY],
})
export class AiModule {}
