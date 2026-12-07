import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import type { CreateChannelInput } from './dtos/create-channel.dto.js';
import type { UpdateChannelInput } from './dtos/update-channel.dto.js';

interface ChannelGroup {
  serverId: string;
  categoryId: string | null;
}

const THREAD_RENAMES = {
  threadRenames: { orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }] },
  threadResolutionEvents: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
};

export class ChannelsTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({ where: { id: serverId } });
  }

  findCategory(categoryId: string) {
    return this.tx.category.findUnique({ where: { id: categoryId } });
  }

  findChannel(channelId: string) {
    return this.tx.channel.findUnique({ where: { id: channelId } });
  }

  /** Varios canales de una vez (los que no existen no vuelven). */
  findChannels(channelIds: readonly string[]) {
    return this.tx.channel.findMany({ where: { id: { in: [...channelIds] } } });
  }

  findRole(roleId: string) {
    return this.tx.role.findUnique({ where: { id: roleId } });
  }

  findRoles(serverId: string, roleIds: readonly string[]) {
    return this.tx.role.findMany({
      where: { serverId, id: { in: [...roleIds] } },
      select: { id: true },
    });
  }

  advancePermissionsVersion(channelId: string, expectedVersion: number) {
    return this.tx.channel.updateMany({
      where: { id: channelId, permissionsVersion: expectedVersion },
      data: { permissionsVersion: { increment: 1 } },
    });
  }

  listRolesWithChannelPermissions(serverId: string, channelId: string) {
    return this.tx.role.findMany({
      where: { serverId },
      orderBy: [{ position: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        position: true,
        channelPermissions: { where: { serverId, channelId }, select: { allow: true, deny: true } },
      },
    });
  }

  async findChannelRolePermissions(
    channelId: string,
    serverId: string,
    roleIds: readonly string[],
  ) {
    const overrides = await this.tx.channelRolePermission.findMany({
      where: { channelId, serverId, roleId: { in: [...roleIds] } },
      select: { roleId: true, allow: true, deny: true, role: { select: { position: true } } },
    });
    return overrides.map(({ role, ...override }) => ({ ...override, position: role.position }));
  }

  /** Como findChannelRolePermissions, para varios canales del mismo servidor a la vez. */
  async findChannelsRolePermissions(
    channelIds: readonly string[],
    serverId: string,
    roleIds: readonly string[],
  ) {
    const overrides = await this.tx.channelRolePermission.findMany({
      where: { channelId: { in: [...channelIds] }, serverId, roleId: { in: [...roleIds] } },
      select: {
        channelId: true,
        roleId: true,
        allow: true,
        deny: true,
        role: { select: { position: true } },
      },
    });
    return overrides.map(({ role, ...override }) => ({ ...override, position: role.position }));
  }

  findRolePermissionOverride(channelId: string, roleId: string) {
    return this.tx.channelRolePermission.findUnique({
      where: { channelId_roleId: { channelId, roleId } },
    });
  }

  async findServerChannelRolePermissions(serverId: string, roleIds: readonly string[]) {
    const overrides = await this.tx.channelRolePermission.findMany({
      where: { serverId, roleId: { in: [...roleIds] } },
      select: {
        channelId: true,
        roleId: true,
        allow: true,
        deny: true,
        role: { select: { position: true } },
      },
    });
    return overrides.map(({ role, ...override }) => ({ ...override, position: role.position }));
  }

  putRolePermissionOverride(
    channelId: string,
    roleId: string,
    serverId: string,
    input: { allow: string[]; deny: string[] },
    channelType: 'TEXT' | 'VOICE' | 'THREAD',
  ) {
    return this.tx.channelRolePermission.upsert({
      where: { channelId_roleId: { channelId, roleId } },
      create: { channelId, roleId, serverId, channelType, ...input },
      update: input,
    });
  }

  deleteRolePermissionOverride(channelId: string, roleId: string) {
    return this.tx.channelRolePermission.deleteMany({ where: { channelId, roleId } });
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({ where: { serverId_userId: { serverId, userId } } });
  }

  findMembershipWithRoles(serverId: string, userId: string) {
    return this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      include: {
        roles: {
          where: { role: { serverId } },
          include: { role: { select: { id: true, permissions: true } } },
        },
      },
    });
  }

  /** Aislamiento del usuario en el servidor (vigente o vencido; lo compara el servicio). */
  findMemberTimeout(serverId: string, userId: string) {
    return this.tx.memberTimeout.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { until: true },
    });
  }

  findMembershipsWithRoles(serverId: string, userIds: readonly string[]) {
    return this.tx.membership.findMany({
      where: { serverId, userId: { in: [...userIds] } },
      select: {
        userId: true,
        roles: {
          where: { role: { serverId } },
          select: { role: { select: { id: true, permissions: true } } },
        },
      },
    });
  }

  list(serverId: string) {
    return this.tx.channel.findMany({
      // Los hilos no forman parte de la navegación normal del servidor.
      where: { serverId, parentChannelId: null },
      orderBy: [
        { categoryId: { sort: 'asc', nulls: 'first' } },
        { position: 'asc' },
        { id: 'asc' },
      ],
    });
  }

  listThreads(serverId: string, parentChannelId: string, includeArchived: boolean) {
    return this.tx.channel.findMany({
      where: {
        serverId,
        parentChannelId,
        ...(includeArchived ? {} : { archived: false }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: THREAD_RENAMES,
    });
  }

  listThreadRenames(threadId: string) {
    return this.tx.threadRename.findMany({
      where: { threadId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  createThreadRename(input: { threadId: string; actorId: string; name: string }) {
    return this.tx.threadRename.create({ data: input });
  }

  listThreadResolutionEvents(threadId: string) {
    return this.tx.threadResolutionEvent.findMany({
      where: { threadId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  createThreadResolutionEvents(
    events: {
      threadId: string;
      actorId: string;
      kind: 'RESOLVED' | 'ANSWER_ACCEPTED' | 'REOPENED';
      messageId: string | null;
    }[],
  ) {
    return this.tx.threadResolutionEvent.createMany({ data: events });
  }

  listThreadIds(parentChannelId: string) {
    return this.tx.channel.findMany({
      where: { parentChannelId },
      select: { id: true, createdAt: true },
    });
  }

  createThread(
    serverId: string,
    input: {
      name: string;
      parentChannelId: string;
      ownerId: string;
      sourceMessageId: string | null;
    },
  ) {
    return this.tx.channel.create({
      data: {
        serverId,
        name: input.name,
        type: 'THREAD',
        categoryId: null,
        position: 0,
        parentChannelId: input.parentChannelId,
        ownerId: input.ownerId,
        sourceMessageId: input.sourceMessageId,
      },
      include: THREAD_RENAMES,
    });
  }

  updateThread(
    threadId: string,
    input: {
      name?: string;
      archived?: boolean;
      archivedAt?: Date | null;
      resolved?: boolean;
      resolvedAt?: Date | null;
      acceptedMessageId?: string | null;
    },
  ) {
    return this.tx.channel.update({
      where: { id: threadId },
      data: input,
      include: THREAD_RENAMES,
    });
  }

  delete(channelId: string) {
    return this.tx.channel.delete({ where: { id: channelId } });
  }

  closePositionGap(group: ChannelGroup, position: number) {
    return this.tx.channel.updateMany({
      where: { ...group, position: { gt: position } },
      data: { position: { decrement: 1 } },
    });
  }

  update(channelId: string, input: UpdateChannelInput & { position?: number }) {
    return this.tx.channel.update({ where: { id: channelId }, data: input });
  }

  findByName(group: ChannelGroup, name: string) {
    return this.tx.channel.findFirst({
      where: { ...group, name: { equals: name } },
      select: { id: true },
    });
  }

  async maxPosition(group: ChannelGroup) {
    const { _max } = await this.tx.channel.aggregate({ where: group, _max: { position: true } });
    return _max.position;
  }

  shiftPositions(group: ChannelGroup, position: number) {
    return this.tx.channel.updateMany({
      where: { ...group, position: { gte: position } },
      data: { position: { increment: 1 } },
    });
  }

  shiftRange(group: ChannelGroup, from: number, to: number) {
    return this.tx.channel.updateMany({
      where: { ...group, position: from < to ? { gt: from, lte: to } : { gte: to, lt: from } },
      data: { position: { increment: from < to ? -1 : 1 } },
    });
  }

  create(serverId: string, input: CreateChannelInput, position: number) {
    return this.tx.channel.create({ data: { serverId, ...input, position } });
  }
}

export class ChannelsRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(
    work: (repository: ChannelsTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new ChannelsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
