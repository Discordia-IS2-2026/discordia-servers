import { HttpError } from '../../http/errors.js';
import type { ChannelsRepository } from './channels.repository.js';
import type { CreateChannelInput } from './dtos/create-channel.dto.js';
import type { UpdateChannelInput } from './dtos/update-channel.dto.js';

export class ChannelsService {
  constructor(private readonly repository: ChannelsRepository) {}

  delete(serverId: string, channelId: string, userId: string) {
    return this.repository.transaction(async (repository) => {
      await repository.lockServer(serverId);
      const server = await repository.findServer(serverId);
      if (!server) throw new HttpError(404, 'server not found');
      if (server.ownerId !== userId) throw new HttpError(403, 'only the server owner can delete channels');
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new HttpError(404, 'channel not found');
      await repository.delete(channelId);
      await repository.closePositionGap({ serverId, categoryId: channel.categoryId }, channel.position);
    });
  }

  update(serverId: string, channelId: string, userId: string, input: UpdateChannelInput) {
    return this.repository.transaction(async (repository) => {
      await repository.lockServer(serverId);
      const server = await repository.findServer(serverId);
      if (!server) throw new HttpError(404, 'server not found');
      if (server.ownerId !== userId) {
        throw new HttpError(403, 'only the server owner can edit channels');
      }
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new HttpError(404, 'channel not found');
      if (input.name !== undefined) {
        const duplicate = await repository.findByName({ serverId, categoryId: channel.categoryId }, input.name);
        if (duplicate && duplicate.id !== channelId) {
          throw new HttpError(409, 'a channel with this name already exists in this category');
        }
      }
      return repository.update(channelId, input);
    });
  }

  create(serverId: string, userId: string, input: CreateChannelInput) {
    return this.repository.transaction(async (repository) => {
      await repository.lockServer(serverId);
      const server = await repository.findServer(serverId);
      if (!server) throw new HttpError(404, 'server not found');
      if (server.ownerId !== userId) throw new HttpError(403, 'only the server owner can create channels');
      if (input.categoryId !== null) {
        const category = await repository.findCategory(input.categoryId);
        if (!category || category.serverId !== serverId) {
          throw new HttpError(400, 'category must belong to this server');
        }
      }
      const group = { serverId, categoryId: input.categoryId };
      const duplicate = await repository.findByName(group, input.name);
      if (duplicate) throw new HttpError(409, 'a channel with this name already exists in this category');
      const endPosition = ((await repository.maxPosition(group)) ?? -1) + 1;
      if (endPosition > 2147483647) throw new HttpError(409, 'channel positions are exhausted');
      const position = input.position ?? endPosition;
      if (position > endPosition) {
        throw new HttpError(400, `position must be between 0 and ${endPosition}`);
      }
      if (position < endPosition) await repository.shiftPositions(group, position);
      return repository.create(serverId, input, position);
    });
  }
}
