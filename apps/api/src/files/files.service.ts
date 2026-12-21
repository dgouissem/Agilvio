import { ConflictException, Inject, Injectable, NotFoundException, BadRequestException, BadGatewayException, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { ItemsService } from '../items/items.service.js';
import { FILE_STORE } from '../tokens.js';
import type { FileStore } from './file-store.js';

/** What the upload interceptor (multer, in memory) hands over. */
export interface UploadedFileData {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** 25 MB per file (spec v0.8, confirmed 2026-12-19). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const FILE_FIELDS = { id: true, name: true, contentType: true, size: true, scanStatus: true, createdAt: true } as const;

/**
 * Files attached to items (US-208): stored in the company's own container,
 * scanned for malware, and opened only through short-lived download links.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly db: TenantDb,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
    @Inject(FILE_STORE) private readonly store: FileStore,
  ) {}

  async upload(ctx: TenantContext, projectId: string, itemId: string, file: UploadedFileData | undefined) {
    if (!file) throw new BadRequestException({ code: 'FILE_MISSING' });
    if (file.size > MAX_FILE_BYTES) throw new BadRequestException({ code: 'FILE_TOO_LARGE' });
    await this.items.assertEditor(ctx, projectId, itemId);

    const id = randomUUID();
    const name = cleanName(file.originalname);
    const blobPath = `items/${itemId}/${id}`;
    try {
      await this.store.put(ctx.tenantId, blobPath, file.buffer, file.mimetype || 'application/octet-stream');
    } catch (error) {
      this.logger.warn(`FILE_STORE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadGatewayException({ code: 'FILE_STORE_FAILED' });
    }
    return this.db.withTenant(ctx, async (tx) => {
      const row = await tx.itemFile.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          itemId,
          name,
          contentType: file.mimetype || 'application/octet-stream',
          size: file.size,
          blobPath,
          uploadedBy: ctx.userId,
        },
        select: FILE_FIELDS,
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'file.uploaded',
        recordType: 'ItemFile',
        recordId: id,
        correlationId: ctx.correlationId,
        details: { itemId, size: file.size, contentType: row.contentType },
      });
      return row;
    });
  }

  /** A download link valid for a few minutes, once the scan says the file is clean. */
  async open(ctx: TenantContext, projectId: string, itemId: string, fileId: string) {
    await this.items.assertReader(ctx, projectId);
    const file = await this.db.withTenant(ctx, (tx) =>
      tx.itemFile.findFirst({ where: { id: fileId, itemId, item: { projectId } } }),
    );
    if (!file) throw new NotFoundException({ code: 'NOT_FOUND' });

    let status = file.scanStatus;
    if (status === 'pending') {
      status = await this.store.scanResult(ctx.tenantId, file.blobPath).catch(() => 'pending' as const);
      if (status !== 'pending') {
        await this.db.withTenant(ctx, (tx) => tx.itemFile.update({ where: { id: file.id }, data: { scanStatus: status } }));
      }
    }
    if (status !== 'clean') throw new ConflictException({ code: 'FILE_NOT_CLEAN', scanStatus: status });

    const url = await this.store.readUrl(ctx.tenantId, file.blobPath, file.name);
    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'file.opened',
        recordType: 'ItemFile',
        recordId: file.id,
        correlationId: ctx.correlationId,
        details: { itemId },
      }),
    );
    return { url };
  }
}

/** Keeps the name readable but never a path or control characters. */
function cleanName(raw: string): string {
  // Multer reads multipart names as latin1; browsers send UTF-8.
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
  const base = utf8.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  return cleaned || 'file';
}
