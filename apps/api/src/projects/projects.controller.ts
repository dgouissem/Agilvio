import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';

/**
 * Read-only for now: enough to show a company's projects and to prove
 * isolation. Creating projects and members comes with Feature F1.3.
 */
@Controller('projects')
@UseGuards(TenantGuard)
export class ProjectsController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  list(@Ctx() ctx: TenantContext) {
    return this.db.withTenant(ctx, (tx) =>
      tx.project.findMany({
        select: { id: true, key: true, name: true, createdAt: true },
        orderBy: { name: 'asc' },
        take: 100,
      }),
    );
  }

  @Get(':id')
  async get(@Ctx() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const project = await this.db.withTenant(ctx, (tx) =>
      tx.project.findUnique({
        where: { id },
        select: { id: true, key: true, name: true, createdAt: true },
      }),
    );
    // Another company's project looks exactly like a missing one.
    if (!project) throw new NotFoundException({ code: 'NOT_FOUND' });
    return project;
  }
}
