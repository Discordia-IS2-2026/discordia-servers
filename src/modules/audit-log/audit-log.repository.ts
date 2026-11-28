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

  list(
    serverId: string,
    { limit, cursor, action, actorId, userId, order = 'desc' }: ListAuditLogInput,
  ) {
    const comparison = order === 'asc' ? 'gt' : 'lt';
    return this.db.userModerationAction.findMany({
      where: {
        serverId,
        ...(action !== undefined && { action }),
        ...(actorId !== undefined && { actorId }),
        ...(userId !== undefined && { userId }),
        ...(cursor && {
          OR: [
            { occurredAt: { [comparison]: cursor.timestamp } },
            { occurredAt: cursor.timestamp, id: { [comparison]: cursor.id } },
          ],
        }),
      },
      orderBy: [{ occurredAt: order }, { id: order }],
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

  async participants(serverId: string) {
    const [actors, users] = await Promise.all([
      this.db.userModerationAction.findMany({
        where: { serverId },
        distinct: ['actorId'],
        select: { actorId: true },
      }),
      this.db.userModerationAction.findMany({
        where: { serverId },
        distinct: ['userId'],
        select: { userId: true },
      }),
    ]);
    return { actorIds: actors.map((row) => row.actorId), userIds: users.map((row) => row.userId) };
  }
}
