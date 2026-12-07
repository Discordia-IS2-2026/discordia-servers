import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { countActiveBoosts } from '../boosts/boost-levels.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import { pruneDeletedServerEvents } from '../outbox/prune-deleted-server-events.js';
import type { UpdateServerDto } from './dtos/update-server.dto.js';

export interface DefaultChannelData {
  name: string;
  type: 'TEXT' | 'VOICE';
  position: number;
  categoryId: string | null;
}

export class ServersTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  countActiveBoosts(serverId: string): Promise<number> {
    return countActiveBoosts(this.tx, serverId);
  }

  findServer(serverId: string) {
    return this.tx.server.findUnique({ where: { id: serverId } });
  }

  async deleteServer(serverId: string) {
    await this.tx.channel.deleteMany({ where: { serverId } });
    await this.tx.category.deleteMany({ where: { serverId } });
    // Memberships, invitations, bans, ownership transfers and suspensions cascade
    // through their foreign keys.
    await this.tx.server.delete({ where: { id: serverId } });
  }

  listChannels(serverId: string) {
    return this.tx.channel.findMany({
      where: { serverId },
      select: { id: true, createdAt: true },
      orderBy: { id: 'asc' },
    });
  }

  async createServer(name: string, ownerId: string, iconUrl: string | null) {
    const server = await this.tx.server.create({ data: { name, ownerId, iconUrl } });
    await this.tx.serverCreation.create({ data: { id: server.id, createdAt: server.createdAt } });
    return server;
  }

  findMembershipWithRoles(serverId: string, userId: string) {
    return this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      include: {
        roles: {
          where: { role: { serverId } },
          include: { role: { select: { id: true, permissions: true } } },
        },
      },
    });
  }

  updateServer(serverId: string, data: UpdateServerDto) {
    return this.tx.server.update({ where: { id: serverId }, data });
  }

  createMembership(serverId: string, userId: string) {
    return this.tx.membership.create({ data: { serverId, userId } });
  }

  /** Crea una categoría y devuelve su id (los canales de la plantilla lo necesitan). */
  async createCategory(serverId: string, name: string, position: number) {
    const category = await this.tx.category.create({
      data: { serverId, name, position },
      select: { id: true },
    });
    return category.id;
  }

  createChannels(serverId: string, channels: readonly DefaultChannelData[]) {
    return this.tx.channel.createMany({
      data: channels.map((channel) => ({ serverId, ...channel })),
    });
  }
}

export class ServersRepository {
  constructor(private readonly db: PrismaClient) {}

  listForUser(userId: string) {
    return this.db.membership.findMany({
      where: { userId },
      orderBy: [{ joinedAt: 'asc' }, { serverId: 'asc' }],
      select: {
        server: {
          select: {
            id: true,
            name: true,
            iconUrl: true,
            bannerUrl: true,
            ownerId: true,
            suspendedAt: true,
          },
        },
      },
    });
  }

  /** Servidores activos donde estan ambos usuarios (interseccion, CA1). */
  listCommonServers(viewerId: string, targetUserId: string) {
    return this.db.membership.findMany({
      where: {
        userId: viewerId,
        server: {
          suspendedAt: null,
          memberships: { some: { userId: targetUserId } },
        },
      },
      orderBy: [{ joinedAt: 'asc' }, { serverId: 'asc' }],
      select: {
        server: {
          select: { id: true, name: true, iconUrl: true },
        },
      },
    });
  }

  transaction<T>(
    work: (repository: ServersTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new ServersTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }

  pruneDeletedServerEvents(serverId: string): Promise<void> {
    return pruneDeletedServerEvents(this.db, serverId);
  }
}
