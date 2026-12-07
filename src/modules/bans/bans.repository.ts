import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import type { BanAuthorityReader, BanMemberRoles } from './ban-permission-checker.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import type { CreateBanDto } from './dtos/create-ban.dto.js';
import type { ListBansInput } from './dtos/list-bans.dto.js';

export class BansTransactionRepository implements BanAuthorityReader {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async findMemberRoles(serverId: string, userId: string): Promise<BanMemberRoles> {
    const membership = await this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: {
        roles: {
          where: { role: { serverId } },
          select: { role: { select: { position: true, permissions: true } } },
        },
      },
    });
    return membership ? membership.roles.map(({ role }) => role) : null;
  }

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  async createBanIfAbsent(serverId: string, bannedBy: string, input: CreateBanDto) {
    const result = await this.tx.serverBan.createMany({
      data: { serverId, userId: input.userId, bannedBy, reason: input.reason },
      skipDuplicates: true,
    });
    const ban = await this.tx.serverBan.findUniqueOrThrow({
      where: { serverId_userId: { serverId, userId: input.userId } },
    });

    if (result.count === 1) {
      await this.tx.userModerationAction.create({
        data: {
          userId: input.userId,
          serverId,
          action: 'SERVER_BANNED',
          actorId: bannedBy,
          reason: input.reason,
          occurredAt: ban.createdAt,
        },
      });
    }
    return { ban, created: result.count === 1 };
  }

  async deleteBan(serverId: string, userId: string, actorId: string) {
    const result = await this.tx.serverBan.deleteMany({ where: { serverId, userId } });
    if (result.count > 0) {
      await this.tx.userModerationAction.create({
        data: { userId, serverId, action: 'SERVER_UNBANNED', actorId },
      });
    }
    return result;
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true },
    });
  }

  deleteMembership(membershipId: string) {
    return this.tx.membership.deleteMany({ where: { id: membershipId } });
  }

  /**
   * Cancela la transferencia pendiente hacia userId (si hay) y devuelve las filas
   * canceladas, en la misma transacción, para publicar un evento por cada una.
   */
  cancelPendingRecipientTransfer(serverId: string, userId: string, resolvedAt: Date) {
    return this.tx.ownershipTransfer.updateManyAndReturn({
      where: { serverId, toUserId: userId, status: 'PENDING' },
      data: { status: 'CANCELLED', resolvedAt },
      select: {
        id: true,
        serverId: true,
        fromOwnerId: true,
        toUserId: true,
        createdAt: true,
        resolvedAt: true,
      },
    });
  }
}

export class BansRepository implements BanAuthorityReader {
  constructor(private readonly db: PrismaClient) {}

  async findMemberRoles(serverId: string, userId: string): Promise<BanMemberRoles> {
    const membership = await this.db.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: {
        roles: {
          where: { role: { serverId } },
          select: { role: { select: { position: true, permissions: true } } },
        },
      },
    });
    return membership ? membership.roles.map(({ role }) => role) : null;
  }

  findServer(serverId: string) {
    return this.db.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  listBans(serverId: string, input: ListBansInput) {
    return this.db.serverBan.findMany({
      where: {
        serverId,
        ...(input.cursor
          ? {
              OR: [
                { createdAt: { gt: input.cursor.createdAt } },
                { createdAt: input.cursor.createdAt, id: { gt: input.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
  }

  transaction<T>(
    work: (repository: BansTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new BansTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
