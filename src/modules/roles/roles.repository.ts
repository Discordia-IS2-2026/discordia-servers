import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { ListMembersInput } from '../memberships/dtos/list-members.dto.js';

export class RolesTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({ where: { id: serverId } });
  }

  findMembership(membershipId: string, serverId: string) {
    return this.tx.membership.findUnique({
      where: { id: membershipId },
      include: {
        roles: {
          where: { role: { serverId } },
          include: { role: { select: { id: true, position: true } } },
        },
      },
    });
  }

  findRole(roleId: string) {
    return this.tx.role.findUnique({ where: { id: roleId } });
  }

  updateDefaultRole(serverId: string, roleId: string | null) {
    return this.tx.server.update({
      where: { id: serverId },
      data: { defaultRoleId: roleId },
      select: { id: true, defaultRoleId: true },
    });
  }

  async listRoleMembers(serverId: string, roleId: string, input: ListMembersInput) {
    const where = { serverId, roles: { some: { roleId, role: { serverId } } } };
    // Both queries share the surrounding serializable snapshot. Pagination
    // stays in PostgreSQL; only membership metadata is selected.
    const [rows, total] = await Promise.all([
      this.tx.membership.findMany({
        where: {
          ...where,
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
      }),
      this.tx.membership.count({ where }),
    ]);
    return { rows, total };
  }

  /** Roles del servidor, del de mayor jerarquía al de menor (posición desc). */
  listRoles(serverId: string) {
    return this.tx.role.findMany({
      where: { serverId },
      orderBy: [{ position: 'desc' }, { id: 'asc' }],
    });
  }

  /** `Server.defaultPermissions`: permisos que todo miembro tiene sin rol. */
  updateDefaultPermissions(serverId: string, permissions: readonly string[]) {
    return this.tx.server.update({
      where: { id: serverId },
      data: { defaultPermissions: [...permissions] },
      select: { id: true, defaultPermissions: true },
    });
  }

  findMemberRoles(serverId: string, userId: string) {
    return this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      include: {
        roles: {
          where: { role: { serverId } },
          include: { role: { select: { id: true, position: true, permissions: true } } },
        },
      },
    });
  }

  updatePermissions(roleId: string, permissions: readonly string[]) {
    return this.tx.role.update({ where: { id: roleId }, data: { permissions: [...permissions] } });
  }

  reorder(serverId: string, roleIds: readonly string[]) {
    return this.tx.$executeRaw`
      UPDATE "Role" r SET position = (${roleIds.length} - ordering.ordinal)::INTEGER, "updatedAt" = now()
      FROM unnest(${[...roleIds]}::TEXT[]) WITH ORDINALITY AS ordering(id, ordinal)
      WHERE r.id = ordering.id AND r."serverId" = ${serverId}
        AND r.position IS DISTINCT FROM (${roleIds.length} - ordering.ordinal)::INTEGER
    `;
  }

  shiftForInsertion(serverId: string, position: number) {
    return this.tx.role.updateMany({
      where: { serverId, position: { gte: position } },
      data: { position: { increment: 1 } },
    });
  }

  assign(membershipId: string, roleId: string) {
    return this.tx.membershipRole.createMany({
      data: [{ membershipId, roleId }],
      skipDuplicates: true,
    });
  }

  removeAssignment(membershipId: string, roleId: string) {
    return this.tx.membershipRole.deleteMany({ where: { membershipId, roleId } });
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
