import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import type { AppRequest } from './request-context.js';

const SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Gives every request a correlation ID, reused in audit events and logs. */
@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: AppRequest, res: Response, next: NextFunction) {
    const incoming = req.header('x-correlation-id');
    const correlationId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    req.ctx = { ...req.ctx, correlationId };
    res.setHeader('x-correlation-id', correlationId);
    next();
  }
}
