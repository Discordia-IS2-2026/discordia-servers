import type { PrismaClient } from '../../generated/prisma/client.js';
import type { ListAuditLogInput } from './dtos/list-audit-log.dto.js';

export class AuditLogRepository {
  constructor(private readonly db: PrismaClient) {}

  findServer(serverId: string) {
    return this.db.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  findMembershipWithRoles(serverId: string, userId: string) {
    return this.db.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      include: { roles: { where: { role: { serverId } }, include: { role: true } } },
    });
  }

  list(serverId: string, { limit, cursor }: ListAuditLogInput) {
    return this.db.userModerationAction.findMany({
      where: {
        serverId,
        ...(cursor && {
          OR: [
            { occurredAt: { lt: cursor.timestamp } },
            { occurredAt: cursor.timestamp, id: { lt: cursor.id } },
          ],
        }),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        action: true,
        actorId: true,
        userId: true,
        occurredAt: true,
        reason: true,
        until: true,
      },
    });
  }
}
