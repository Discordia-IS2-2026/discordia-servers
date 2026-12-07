import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import type { ListMembersInput } from './dtos/list-members.dto.js';

export class MembershipsTransactionRepository {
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
      select: { id: true, serverId: true, userId: true },
    });
  }

  findMembershipById(serverId: string, membershipId: string) {
    return this.tx.membership.findFirst({
      where: { id: membershipId, serverId },
      select: { id: true, serverId: true, userId: true },
    });
  }

  async findMemberRoles(serverId: string, userId: string) {
    const membership = await this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: {
        roles: {
          where: { role: { serverId } },
          select: {
            role: { select: { position: true, permissions: true } },
          },
        },
      },
    });
    return membership ? membership.roles.map(({ role }) => role) : null;
  }

  async deleteMembership(
    membershipId: string,
    moderation?: { serverId: string; userId: string; actorId: string },
  ) {
    const result = await this.tx.membership.deleteMany({ where: { id: membershipId } });
    if (result.count > 0 && moderation) {
      await this.tx.userModerationAction.create({
        data: { ...moderation, action: 'SERVER_KICKED' },
      });
    }
    return result;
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

export class MembershipsRepository {
  constructor(private readonly db: PrismaClient) {}

  findServer(serverId: string) {
    return this.db.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, defaultPermissions: true, suspendedAt: true },
    });
  }

  findMembership(serverId: string, userId: string) {
    return this.db.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true, serverId: true, userId: true },
    });
  }

  /** Membresía con los roles del miembro (para los permisos base del actor). */
  findMembershipWithRoles(serverId: string, userId: string) {
    return this.db.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      include: {
        roles: {
          where: { role: { serverId } },
          include: { role: { select: { id: true, permissions: true } } },
        },
      },
    });
  }

  /** `roleIds` que existen dentro del servidor (los ajenos se descartan). */
  listRoleIds(serverId: string, roleIds: string[]) {
    return this.db.role.findMany({
      where: { serverId, id: { in: roleIds } },
      select: { id: true },
    });
  }

  /** Miembros del servidor que tienen al menos uno de esos roles. */
  listUserIdsByRoleIds(serverId: string, roleIds: string[]) {
    return this.db.membership.findMany({
      where: { serverId, roles: { some: { roleId: { in: roleIds } } } },
      select: { userId: true },
    });
  }

  listMemberships(serverId: string, input: ListMembersInput) {
    return this.db.membership.findMany({
      where: {
        serverId,
        ...(input.cursor
          ? {
              OR: [
                { joinedAt: { gt: input.cursor.joinedAt } },
                { joinedAt: input.cursor.joinedAt, id: { gt: input.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      select: { id: true, userId: true, joinedAt: true },
    });
  }

  /** Aislamientos vigentes (`until` posterior a `now`) de esos usuarios en el servidor. */
  listActiveTimeouts(serverId: string, userIds: string[], now: Date) {
    return this.db.memberTimeout.findMany({
      where: { serverId, userId: { in: userIds }, until: { gt: now } },
      select: { userId: true, until: true },
    });
  }

  /** Todos los userIds miembros del servidor (expansión de `@everyone`, CA3). */
  listAllMemberIds(serverId: string) {
    return this.db.membership.findMany({
      where: { serverId },
      select: { userId: true },
      orderBy: { userId: 'asc' },
    });
  }

  /** Ids de `userIds` que son miembros del servidor (intersección, sin paginar). */
  listMemberIds(serverId: string, userIds: string[]) {
    return this.db.membership.findMany({
      where: { serverId, userId: { in: userIds } },
      select: { userId: true },
    });
  }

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
