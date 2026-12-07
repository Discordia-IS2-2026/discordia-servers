import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { BanAuthorityReader } from '../bans/ban-permission-checker.js';
import type { ScheduledOutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';

export interface UpsertMemberTimeoutInput {
  serverId: string;
  userId: string;
  until: Date;
  moderatorId: string;
  reason: string | null;
}

export class TimeoutsTransactionRepository implements BanAuthorityReader {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  findMembershipById(serverId: string, membershipId: string) {
    return this.tx.membership.findFirst({
      where: { id: membershipId, serverId },
      select: { id: true, userId: true },
    });
  }

  /** Lo usa el BanPermissionChecker para la jerarquía (misma foto que la transacción). */
  async findMemberRoles(serverId: string, userId: string) {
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

  findTimeout(serverId: string, userId: string) {
    return this.tx.memberTimeout.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { until: true },
    });
  }

  async upsertTimeout({ serverId, userId, until, moderatorId, reason }: UpsertMemberTimeoutInput) {
    const result = await this.tx.memberTimeout.upsert({
      where: { serverId_userId: { serverId, userId } },
      create: { serverId, userId, until, moderatorId, reason },
      update: { until, moderatorId, reason },
      select: { until: true },
    });
    await this.tx.userModerationAction.create({
      data: { serverId, userId, action: 'TIMEOUT_APPLIED', actorId: moderatorId, reason, until },
    });
    return result;
  }

  async deleteTimeout(serverId: string, userId: string, actorId: string | null) {
    const result = await this.tx.memberTimeout.deleteMany({ where: { serverId, userId } });
    if (result.count > 0 && actorId) {
      await this.tx.userModerationAction.create({
        data: { serverId, userId, action: 'TIMEOUT_REMOVED', actorId },
      });
    }
    return result;
  }
}

export class TimeoutsRepository {
  constructor(private readonly db: PrismaClient) {}

  findServer(serverId: string) {
    return this.db.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  findMembership(serverId: string, userId: string) {
    return this.db.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true },
    });
  }

  findTimeout(serverId: string, userId: string) {
    return this.db.memberTimeout.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { until: true },
    });
  }

  transaction<T>(
    work: (
      repository: TimeoutsTransactionRepository,
      outbox: ScheduledOutboxEventRepository,
    ) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new TimeoutsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
