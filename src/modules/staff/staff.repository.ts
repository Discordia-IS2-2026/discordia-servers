import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import { pruneDeletedServerEvents } from '../outbox/prune-deleted-server-events.js';
import { ServersTransactionRepository } from '../servers/servers.repository.js';
import type { ListStaffServersInput } from './dtos/list-staff-servers.dto.js';
import { STAFF_SERVER_SUSPENSION_SELECT } from './dtos/staff-server-suspension.dto.js';

// Prisma traduce contains a ILIKE sin escapar comodines; la barra invertida es el escape por defecto de PostgreSQL.
const escapeLikePattern = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

export const STAFF_SERVER_SELECT = {
  id: true,
  name: true,
  iconUrl: true,
  ownerId: true,
  createdAt: true,
  suspendedAt: true,
  _count: { select: { memberships: true } },
  // El índice parcial garantiza a lo sumo una suspensión abierta por servidor.
  suspensions: {
    where: { reactivatedAt: null },
    take: 1,
    select: STAFF_SERVER_SUSPENSION_SELECT,
  },
} as const;

export class StaffTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, suspendedAt: true },
    });
  }

  listChannelIds(serverId: string) {
    return this.tx.channel.findMany({
      where: { serverId },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
  }

  async suspend(serverId: string, suspendedBy: string, reason: string, suspendedAt: Date) {
    const suspension = await this.tx.serverSuspension.create({
      data: { serverId, suspendedBy, reason, suspendedAt },
    });
    await this.tx.server.update({ where: { id: serverId }, data: { suspendedAt } });
    return suspension;
  }

  async reactivate(serverId: string, reactivatedBy: string, reactivatedAt: Date) {
    // suspendedAt y la fila abierta se escriben juntos en suspend(): siempre existe.
    const suspension = await this.tx.serverSuspension.findFirstOrThrow({
      where: { serverId, reactivatedAt: null },
      select: { id: true },
    });
    await this.tx.serverSuspension.update({
      where: { id: suspension.id },
      data: { reactivatedBy, reactivatedAt },
    });
    await this.tx.server.update({ where: { id: serverId }, data: { suspendedAt: null } });
    return suspension;
  }

  findStaffServer(serverId: string) {
    return this.tx.server.findUniqueOrThrow({
      where: { id: serverId },
      select: STAFF_SERVER_SELECT,
    });
  }

  findServerForDeletion(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, name: true, ownerId: true },
    });
  }

  listChannelsForDeletion(serverId: string) {
    return this.servers.listChannels(serverId);
  }

  recordDeletion(data: {
    serverId: string;
    serverName: string;
    ownerId: string;
    reason: string;
    deletedBy: string;
    deletedAt: Date;
  }) {
    return this.tx.staffServerDeletion.create({ data });
  }

  // El mismo borrado físico que usa el owner: una sola implementación de qué se borra.
  deleteServer(serverId: string) {
    return this.servers.deleteServer(serverId);
  }

  private get servers() {
    return new ServersTransactionRepository(this.tx);
  }
}

export class StaffRepository {
  constructor(private readonly db: PrismaClient) {}

  async serverDossier(serverId: string) {
    const server = await this.db.server.findUnique({
      where: { id: serverId },
      select: STAFF_SERVER_SELECT,
    });
    if (!server) return null;
    const [reports, suspensions, moderationActions] = await Promise.all([
      this.db.serverReport.findMany({
        where: { serverId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          targetType: true,
          targetUserId: true,
          reporterId: true,
          messageId: true,
          channelId: true,
          messageContent: true,
          reason: true,
          status: true,
          createdAt: true,
          resolvedAt: true,
          resolvedBy: true,
        },
      }),
      this.listSuspensions(serverId),
      this.db.userModerationAction.findMany({
        where: { serverId },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          userId: true,
          action: true,
          actorId: true,
          reason: true,
          occurredAt: true,
          until: true,
        },
      }),
    ]);
    return { server, reports, suspensions, moderationActions };
  }

  async userDossier(userId: string) {
    const server = { select: { id: true, name: true, ownerId: true, suspendedAt: true } } as const;
    const [memberships, reports, recentJoins, moderationActions] = await Promise.all([
      this.db.membership.findMany({
        where: { userId },
        orderBy: [{ joinedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, joinedAt: true, server },
      }),
      this.db.serverReport.findMany({
        where: { targetUserId: userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          targetType: true,
          reporterId: true,
          messageId: true,
          channelId: true,
          messageContent: true,
          reason: true,
          status: true,
          createdAt: true,
          resolvedAt: true,
          resolvedBy: true,
          server,
        },
      }),
      this.db.membershipJoin.findMany({
        where: { userId },
        orderBy: [{ joinedAt: 'desc' }, { id: 'desc' }],
        take: 20,
        select: { id: true, joinedAt: true, leftAt: true, server },
      }),
      this.db.userModerationAction.findMany({
        where: { userId },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          serverId: true,
          action: true,
          actorId: true,
          reason: true,
          occurredAt: true,
          until: true,
        },
      }),
    ]);
    const servers = moderationActions.length
      ? await this.db.server.findMany({
          where: { id: { in: [...new Set(moderationActions.map((action) => action.serverId))] } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(servers.map((item) => [item.id, item.name]));
    return {
      memberships,
      reports,
      recentJoins,
      moderationActions: moderationActions.map((action) => ({
        ...action,
        serverName: names.get(action.serverId) ?? null,
      })),
    };
  }

  // _count y la suspensión abierta se resuelven en la misma consulta, sin una query por servidor.
  listServers(input: ListStaffServersInput) {
    return this.db.server.findMany({
      where: {
        ...(input.q
          ? { name: { contains: escapeLikePattern(input.q), mode: 'insensitive' as const } }
          : {}),
        ...(input.status === 'active' ? { suspendedAt: null } : {}),
        ...(input.status === 'suspended' ? { suspendedAt: { not: null } } : {}),
        ...(input.cursor
          ? {
              OR: [
                { createdAt: { lt: input.cursor.createdAt } },
                { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      select: STAFF_SERVER_SELECT,
    });
  }

  serverExists(serverId: string) {
    return this.db.server.findUnique({ where: { id: serverId }, select: { id: true } });
  }

  // Historial completo, la más reciente primero. Un servidor acumula pocas suspensiones.
  listSuspensions(serverId: string) {
    return this.db.serverSuspension.findMany({
      where: { serverId },
      orderBy: [{ suspendedAt: 'desc' }, { id: 'desc' }],
      select: STAFF_SERVER_SUSPENSION_SELECT,
    });
  }

  transaction<T>(
    work: (repository: StaffTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new StaffTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }

  pruneDeletedServerEvents(serverId: string): Promise<void> {
    return pruneDeletedServerEvents(this.db, serverId);
  }
}
