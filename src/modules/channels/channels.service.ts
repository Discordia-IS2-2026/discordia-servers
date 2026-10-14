import { effectivePermissions } from '../roles/effective-permissions.js';
import { PERMISSION_VIEW_CHANNEL } from '../roles/permissions.js';
import { channelDeletedEvent } from '../outbox/deletion-events.js';
import { serverOrderUpdatedEvent } from '../outbox/server-order-events.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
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

  private async canViewChannels(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
  ): Promise<boolean> {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    return (
      server.ownerId === userId || (await repository.findMembership(serverId, userId)) !== null
    );
  }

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
      const permissions = effectivePermissions({
        isOwner,
        roles: membership?.roles.map(({ role }) => role) ?? [],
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
      if (!(await this.canViewChannels(repository, serverId, userId))) {
        throw new ForbiddenError('only server members can view channels');
      }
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
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
      await repository.delete(channelId);
      await repository.closePositionGap(
        { serverId, categoryId: channel.categoryId },
        channel.position,
      );
      await outbox.append([channelDeletedEvent(serverId, channelId, userId, new Date())]);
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
