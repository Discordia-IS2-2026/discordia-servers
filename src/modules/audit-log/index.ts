import type { PrismaClient } from '../../generated/prisma/client.js';
import { accessIdentity, bearerToken } from '../../http/access-token.js';
import { UnauthorizedError } from '../../http/errors.js';
import type { SessionRevocationCheck } from '../../http/staff-auth.js';
import { AuditLogController } from './audit-log.controller.js';
import { AuditLogRepository } from './audit-log.repository.js';
import { AuditLogService } from './audit-log.service.js';

export const createAuditLogController = (
  db: PrismaClient,
  secret: string,
  isSessionRevoked: SessionRevocationCheck,
) =>
  new AuditLogController(new AuditLogService(new AuditLogRepository(db)), async (headers) => {
    const identity = accessIdentity(bearerToken(headers.authorization), secret);
    if (await isSessionRevoked(identity.userId, identity.issuedAt))
      throw new UnauthorizedError('access token revoked');
    return identity.userId;
  });
