import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';

export interface DefaultChannelData {
  name: string;
  type: 'TEXT' | 'VOICE';
  position: number;
  categoryId: null;
}

export class ServersTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  createServer(name: string, ownerId: string, iconUrl: string | null) {
    return this.tx.server.create({ data: { name, ownerId, iconUrl } });
  }

  createMembership(serverId: string, userId: string) {
    return this.tx.membership.create({ data: { serverId, userId } });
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
            ownerId: true,
          },
        },
      },
    });
  }

  transaction<T>(
    work: (repository: ServersTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return this.db.$transaction((tx) =>
      work(new ServersTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
