import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';

export class MembershipsTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true },
    });
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true, serverId: true, userId: true },
    });
  }

  deleteMembership(membershipId: string) {
    return this.tx.membership.deleteMany({ where: { id: membershipId } });
  }

  cancelPendingRecipientTransfer(serverId: string, userId: string, resolvedAt: Date) {
    return this.tx.ownershipTransfer.updateMany({
      where: { serverId, toUserId: userId, status: 'PENDING' },
      data: { status: 'CANCELLED', resolvedAt },
    });
  }
}

export class MembershipsRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(
    work: (
      repository: MembershipsTransactionRepository,
      outbox: OutboxEventRepository,
    ) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new MembershipsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
