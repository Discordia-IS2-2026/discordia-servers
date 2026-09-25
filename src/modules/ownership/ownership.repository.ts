import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';

export class OwnershipTransactionRepository {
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
}

export class OwnershipRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(work: (repository: OwnershipTransactionRepository) => Promise<T>): Promise<T> {
    return serializableTransaction(this.db, (tx) => work(new OwnershipTransactionRepository(tx)));
  }
}
