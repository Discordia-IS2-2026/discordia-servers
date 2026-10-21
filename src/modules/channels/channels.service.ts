import { effectivePermissions } from '../roles/effective-permissions.js';
import { effectiveChannelPermissions } from '../roles/effective-channel-permissions.js';
import { PERMISSION_ADMINISTRATOR, PERMISSION_VIEW_CHANNEL } from '../roles/permissions.js';
import type {
  ChannelRolePermissionsInput,
  ChannelRolePermissionsResponseDto,
} from './dtos/channel-role-permissions.dto.js';
import { channelDeletedEvent } from '../outbox/deletion-events.js';
import { serverOrderUpdatedEvent } from '../outbox/server-order-events.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import { assertServerNotSuspended, isServerSuspended } from '../servers/server-suspension.js';
import type { ChannelsRepository, ChannelsTransactionRepository } from './channels.repository.js';
import type {
  CheckMembershipInput,
  CheckMembershipResponseDto,
} from './dtos/check-membership.dto.js';
import { toChannelResponse, type ChannelResponseDto } from './dtos/channel-response.dto.js';
import type { CreateChannelInput } from './dtos/create-channel.dto.js';
import type { UpdateChannelInput } from './dtos/update-channel.dto.js';

export class ChannelsService {
  constructor(private readonly repository: ChannelsRepository) {}

  private async requirePermissionAdministration(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
    channelId: string,
    roleId: string,
  ): Promise<void> {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (server.ownerId !== userId) {
      const membership = await repository.findMembershipWithRoles(serverId, userId);
      const base = effectivePermissions({
        isOwner: false,
        roles: membership?.roles.map(({ role }) => role) ?? [],
        serverDefaults: server.defaultPermissions,
      });
      if (!base.includes(PERMISSION_ADMINISTRATOR))
        throw new ForbiddenError(
          'only the server owner or an administrator can manage channel permissions',
        );
    }
    assertServerNotSuspended(server);
    const channel = await repository.findChannel(channelId);
    if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
    const role = await repository.findRole(roleId);
    if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
  }

  getRolePermissions(
    serverId: string,
    channelId: string,
    roleId: string,
    userId: string,
  ): Promise<ChannelRolePermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      await this.requirePermissionAdministration(repository, serverId, userId, channelId, roleId);
      const override = await repository.findRolePermissionOverride(channelId, roleId);
      return { channelId, roleId, allow: override?.allow ?? [], deny: override?.deny ?? [] };
    });
  }

  putRolePermissions(
    serverId: string,
    channelId: string,
    roleId: string,
    userId: string,
    input: ChannelRolePermissionsInput,
  ): Promise<ChannelRolePermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      await this.requirePermissionAdministration(repository, serverId, userId, channelId, roleId);
      const override = await repository.putRolePermissionOverride(
        channelId,
        roleId,
        serverId,
        input,
      );
      return { channelId, roleId, allow: override.allow, deny: override.deny };
    });
  }

  deleteRolePermissions(
    serverId: string,
    channelId: string,
    roleId: string,
    userId: string,
  ): Promise<void> {
    return this.repository.transaction(async (repository) => {
      await this.requirePermissionAdministration(repository, serverId, userId, channelId, roleId);
      await repository.deleteRolePermissionOverride(channelId, roleId);
    });
  }

  private async findServerForMember(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    const isMember =
      server.ownerId === userId || (await repository.findMembership(serverId, userId)) !== null;
    return { server, isMember };
  }

  // Lo consultan messaging (REST y handshake WS) y voice. Un servidor suspendido
  // responde 200 { allowed: false }: esos clientes solo entienden 200/403, y un
  // código nuevo los haría fallar con 5xx en vez de negar el acceso.
  checkMembership(input: CheckMembershipInput): Promise<CheckMembershipResponseDto> {
    return this.repository.transaction(async (repository) => {
      const channel = await repository.findChannel(input.channelId);
      if (!channel) throw new NotFoundError('channel not found');
      const server = await repository.findServer(channel.serverId);
      if (!server) throw new NotFoundError('server not found');
      const isOwner = server.ownerId === input.userId;
      const membership = isOwner
        ? null
        : await repository.findMembershipWithRoles(channel.serverId, input.userId);
      // Los defaults del servidor son para sus miembros, no para cualquiera que
      // conozca el channelId. Sin membership (y sin ser owner) no hay acceso.
      if ((!isOwner && !membership) || isServerSuspended(server)) {
        return {
          allowed: false,
          serverId: channel.serverId,
          channelType: channel.type,
          permissions: [],
        };
      }
      const basePermissions = effectivePermissions({
        isOwner,
        roles: membership?.roles.map(({ role }) => role) ?? [],
        serverDefaults: server.defaultPermissions,
      });
      const roleIds = membership?.roles.map(({ role }) => role.id) ?? [];
      const overrides =
        !isOwner && !basePermissions.includes(PERMISSION_ADMINISTRATOR) && roleIds.length > 0
          ? await repository.findChannelRolePermissions(input.channelId, channel.serverId, roleIds)
          : [];
      const permissions = effectiveChannelPermissions({
        isOwner,
        basePermissions,
        channelRolePermissions: overrides,
      });
      return {
        allowed: permissions.includes(PERMISSION_VIEW_CHANNEL),
        serverId: channel.serverId,
        channelType: channel.type,
        permissions,
      };
    });
  }

  list(serverId: string, userId: string): Promise<ChannelResponseDto[]> {
    return this.repository.transaction(async (repository) => {
      const { server, isMember } = await this.findServerForMember(repository, serverId, userId);
      if (!isMember) throw new ForbiddenError('only server members can view channels');
      assertServerNotSuspended(server);
      const channels = await repository.list(serverId);
      return channels.map(toChannelResponse);
    });
  }

  delete(serverId: string, channelId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can delete channels');
      assertServerNotSuspended(server);
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
      await repository.delete(channelId);
      await repository.closePositionGap(
        { serverId, categoryId: channel.categoryId },
        channel.position,
      );
      await outbox.append([
        channelDeletedEvent(serverId, channelId, userId, new Date(), channel.createdAt),
      ]);
    });
  }

  update(
    serverId: string,
    channelId: string,
    userId: string,
    input: UpdateChannelInput,
  ): Promise<ChannelResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId) {
        throw new ForbiddenError('only the server owner can edit channels');
      }
      assertServerNotSuspended(server);
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
      const categoryId = input.categoryId === undefined ? channel.categoryId : input.categoryId;
      const moving = categoryId !== channel.categoryId;
      if (moving && categoryId !== null) {
        const category = await repository.findCategory(categoryId);
        if (!category || category.serverId !== serverId) {
          throw new BadRequestError('category must belong to this server');
        }
      }
      if (input.name !== undefined || moving) {
        const duplicate = await repository.findByName(
          { serverId, categoryId },
          input.name ?? channel.name,
        );
        if (duplicate && duplicate.id !== channelId) {
          throw new ConflictError('a channel with this name already exists in this category');
        }
      }
      if (moving) {
        const endPosition = ((await repository.maxPosition({ serverId, categoryId })) ?? -1) + 1;
        if (endPosition > 2147483647) throw new ConflictError('channel positions are exhausted');
        const position = input.position ?? endPosition;
        if (position > endPosition)
          throw new BadRequestError(`position must be between 0 and ${endPosition}`);
        await repository.closePositionGap(
          { serverId, categoryId: channel.categoryId },
          channel.position,
        );
        if (position < endPosition)
          await repository.shiftPositions({ serverId, categoryId }, position);
        const updated = await repository.update(channelId, { ...input, position });
        await outbox.append([serverOrderUpdatedEvent(serverId)]);
        return toChannelResponse(updated);
      }
      if (input.position !== undefined && input.position !== channel.position) {
        const endPosition = (await repository.maxPosition({ serverId, categoryId })) ?? 0;
        if (input.position > endPosition)
          throw new BadRequestError(`position must be between 0 and ${endPosition}`);
        await repository.shiftRange({ serverId, categoryId }, channel.position, input.position);
      }
      const updated = await repository.update(channelId, input);
      if (input.position !== undefined && input.position !== channel.position) {
        await outbox.append([serverOrderUpdatedEvent(serverId)]);
      }
      return toChannelResponse(updated);
    });
  }

  create(serverId: string, userId: string, input: CreateChannelInput): Promise<ChannelResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can create channels');
      assertServerNotSuspended(server);
      if (input.categoryId !== null) {
        const category = await repository.findCategory(input.categoryId);
        if (!category || category.serverId !== serverId) {
          throw new BadRequestError('category must belong to this server');
        }
      }
      const group = { serverId, categoryId: input.categoryId };
      const duplicate = await repository.findByName(group, input.name);
      if (duplicate)
        throw new ConflictError('a channel with this name already exists in this category');
      const endPosition = ((await repository.maxPosition(group)) ?? -1) + 1;
      if (endPosition > 2147483647) throw new ConflictError('channel positions are exhausted');
      const position = input.position ?? endPosition;
      if (position > endPosition) {
        throw new BadRequestError(`position must be between 0 and ${endPosition}`);
      }
      if (position < endPosition) await repository.shiftPositions(group, position);
      return toChannelResponse(await repository.create(serverId, input, position));
    });
  }
}
