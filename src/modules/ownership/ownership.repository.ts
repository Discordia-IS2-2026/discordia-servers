import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';

export class OwnershipTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true },
    });
  }

  findPending(serverId: string) {
    return this.tx.ownershipTransfer.findFirst({
      where: { serverId, status: 'PENDING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  createPending(serverId: string, fromOwnerId: string, toUserId: string) {
    return this.tx.ownershipTransfer.create({
      data: { serverId, fromOwnerId, toUserId, status: 'PENDING', resolvedAt: null },
    });
  }

  findTransfer(transferId: string) {
    return this.tx.ownershipTransfer.findUnique({
      where: { id: transferId },
    });
  }

  updateServerOwner(serverId: string, newOwnerId: string) {
    return this.tx.server.update({
      where: { id: serverId },
      data: { ownerId: newOwnerId },
    });
  }

  updateTransferStatus(
    transferId: string,
    status: 'ACCEPTED' | 'REJECTED' | 'CANCELLED',
    resolvedAt: Date,
  ) {
    return this.tx.ownershipTransfer.update({
      where: { id: transferId },
      data: { status, resolvedAt },
    });
  }
}

export class OwnershipRepository {
  constructor(private readonly db: PrismaClient) {}

  findPendingUserTransfers(userId: string) {
    return this.db.ownershipTransfer.findMany({
      where: {
        status: 'PENDING',
        OR: [{ fromOwnerId: userId }, { toUserId: userId }],
      },
      include: {
        server: { select: { name: true, iconUrl: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  transaction<T>(
    work: (repository: OwnershipTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new OwnershipTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
