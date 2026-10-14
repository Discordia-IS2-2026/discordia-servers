import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';

export class RolesTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({ where: { id: serverId } });
  }

  async maxPosition(serverId: string) {
    const { _max } = await this.tx.role.aggregate({
      where: { serverId },
      _max: { position: true },
    });
    return _max.position;
  }

  create(serverId: string, name: string, position: number, permissions: readonly string[]) {
    return this.tx.role.create({
      data: { serverId, name, position, permissions: [...permissions] },
    });
  }
}

export class RolesRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(work: (repository: RolesTransactionRepository) => Promise<T>): Promise<T> {
    return serializableTransaction(this.db, (tx) => work(new RolesTransactionRepository(tx)));
  }
}
