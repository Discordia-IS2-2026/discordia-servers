import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';

export class CategoriesTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({ where: { id: serverId } });
  }

  findCategory(categoryId: string) {
    return this.tx.category.findUnique({ where: { id: categoryId } });
  }

  updatePosition(categoryId: string, position: number) {
    return this.tx.category.update({ where: { id: categoryId }, data: { position } });
  }

  shiftRange(serverId: string, from: number, to: number) {
    return this.tx.category.updateMany({
      where: { serverId, position: from < to ? { gt: from, lte: to } : { gte: to, lt: from } },
      data: { position: { increment: from < to ? -1 : 1 } },
    });
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({ where: { serverId_userId: { serverId, userId } } });
  }

  findByName(serverId: string, name: string) {
    return this.tx.category.findFirst({ where: { serverId, name }, select: { id: true } });
  }

  async maxPosition(serverId: string) {
    const { _max } = await this.tx.category.aggregate({
      where: { serverId },
      _max: { position: true },
    });
    return _max.position;
  }

  create(serverId: string, name: string, position: number) {
    return this.tx.category.create({ data: { serverId, name, position } });
  }

  list(serverId: string) {
    return this.tx.category.findMany({
      where: { serverId },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
  }
}

export class CategoriesRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(
    work: (
      repository: CategoriesTransactionRepository,
      outbox: OutboxEventRepository,
    ) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new CategoriesTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
