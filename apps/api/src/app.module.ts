import { ApprovalsModule } from './approvals/approvals.module.js';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccessModule } from './access/access.module.js';
import { AiModule } from './ai/ai.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { TokenVerifier } from './auth/token-verifier.js';
import { CorrelationMiddleware } from './common/correlation.middleware.js';
import { ConfigModule } from './config.module.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { PeopleModule } from './people/people.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { SsoModule } from './sso/sso.module.js';
import { ItemsModule } from './items/items.module.js';
import { FilesModule } from './files/files.module.js';
import { SupportModule } from './support/support.module.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { UsersService } from './users/users.service.js';

@Module({
  imports: [ConfigModule, DbModule, AccessModule, AiModule, TenancyModule, ProjectsModule, SupportModule, AuditModule, PeopleModule, SsoModule, ItemsModule, FilesModule, ApprovalsModule, IntegrationsModule],
  controllers: [HealthController],
  providers: [
    TokenVerifier,
    UsersService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationMiddleware).forRoutes('*path');
  }
}
