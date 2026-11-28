import type { PrismaClient } from '../../generated/prisma/client.js';
import { AuditLogController } from './audit-log.controller.js';
import { AuditLogRepository } from './audit-log.repository.js';
import { AuditLogService } from './audit-log.service.js';

export const createAuditLogController = (db: PrismaClient) =>
  new AuditLogController(new AuditLogService(new AuditLogRepository(db)));
