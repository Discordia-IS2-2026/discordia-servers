import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { WordFilterMemberRoles } from './word-filter-permission-checker.js';

export class WordFilterTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true, blockedWords: true },
    });
  }

  async findMemberRoles(serverId: string, userId: string): Promise<WordFilterMemberRoles> {
    const membership = await this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: {
        roles: {
          where: { role: { serverId } },
          select: { role: { select: { permissions: true } } },
        },
      },
    });
    return membership ? membership.roles.map(({ role }) => role) : null;
  }

  async updateBlockedWords(serverId: string, words: readonly string[]): Promise<string[]> {
    const updated = await this.tx.server.update({
      where: { id: serverId },
      data: { blockedWords: [...words] },
      select: { blockedWords: true },
    });
    return updated.blockedWords;
  }
}

export class WordFilterRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(work: (repository: WordFilterTransactionRepository) => Promise<T>): Promise<T> {
    return serializableTransaction(this.db, (tx) => work(new WordFilterTransactionRepository(tx)));
  }
}
