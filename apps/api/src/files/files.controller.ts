import {
  ArgumentsHost,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  Param,
  ParseUUIDPipe,
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { PermissionGuard } from '../access/permission.guard.js';
import { Requires } from '../access/requires.decorator.js';
import { Ctx, type TenantContext } from '../common/request-context.js';
import { TenantGuard } from '../tenancy/tenant.guard.js';
import { FilesService, MAX_FILE_BYTES, type UploadedFileData } from './files.service.js';

/** Answers an upload over 25 MB with the platform's usual error shape. */
@Catch(PayloadTooLargeException)
class FileTooLargeFilter implements ExceptionFilter {
  catch(_: PayloadTooLargeException, host: ArgumentsHost) {
    host.switchToHttp().getResponse<Response>().status(413).json({ code: 'FILE_TOO_LARGE' });
  }
}

@Controller('projects/:id/items/:itemId/files')
@UseGuards(TenantGuard, PermissionGuard)
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @Requires({ on: 'project', action: 'view' })
  @UseFilters(FileTooLargeFilter)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  upload(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @UploadedFile() file: UploadedFileData | undefined,
  ) {
    return this.files.upload(ctx, projectId, itemId, file);
  }

  @Get(':fileId')
  @Requires({ on: 'project', action: 'view' })
  open(
    @Ctx() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    return this.files.open(ctx, projectId, itemId, fileId);
  }
}
