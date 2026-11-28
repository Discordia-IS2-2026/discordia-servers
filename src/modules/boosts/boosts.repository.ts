import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import { countActiveBoosts } from './boost-levels.js';

export class BoostsTransactionRepository {
  constructor(readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: {
        id: true,
        name: true,
        iconUrl: true,
        bannerUrl: true,
        ownerId: true,
        createdAt: true,
        updatedAt: true,
        suspendedAt: true,
      },
    });
  }

  async isMember(serverId: string, userId: string): Promise<boolean> {
    const membership = await this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true },
    });
    return membership !== null;
  }

  countActive(serverId: string): Promise<number> {
    return countActiveBoosts(this.tx, serverId);
  }

  createPending(serverId: string, userId: string) {
    return this.tx.serverBoost.create({ data: { serverId, userId }, select: { id: true } });
  }

  findPendingOf(userId: string, serverId: string) {
    return this.tx.serverBoost.findMany({
      where: { userId, serverId, status: 'PENDING' },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** false si otra request ya lo resolvió. */
  async activate(boostId: string, pricePoints: number): Promise<boolean> {
    const { count } = await this.tx.serverBoost.updateMany({
      where: { id: boostId, status: 'PENDING' },
      data: { status: 'ACTIVE', pricePoints, activatedAt: new Date() },
    });
    return count === 1;
  }

  async discardPending(boostId: string): Promise<void> {
    await this.tx.serverBoost.deleteMany({ where: { id: boostId, status: 'PENDING' } });
  }

  findBoost(serverId: string, boostId: string) {
    return this.tx.serverBoost.findFirst({
      where: { id: boostId, serverId },
      select: { id: true, userId: true, status: true },
    });
  }

  async withdraw(boostId: string): Promise<boolean> {
    const { count } = await this.tx.serverBoost.updateMany({
      where: { id: boostId, status: 'ACTIVE' },
      data: { status: 'WITHDRAWN', withdrawnAt: new Date() },
    });
    return count === 1;
  }

  listActiveOf(serverId: string, userId: string) {
    return this.tx.serverBoost.findMany({
      where: { serverId, userId, status: 'ACTIVE' },
      select: { id: true, pricePoints: true, activatedAt: true, createdAt: true },
      orderBy: [{ activatedAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Perder el nivel 2 quita el banner personalizado (no se puede seguir mostrando). */
  clearBanner(serverId: string) {
    return this.tx.server.update({
      where: { id: serverId },
      data: { bannerUrl: null },
      select: {
        id: true,
        name: true,
        iconUrl: true,
        bannerUrl: true,
        ownerId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }
}

export class BoostsRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(
    work: (repository: BoostsTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new BoostsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
