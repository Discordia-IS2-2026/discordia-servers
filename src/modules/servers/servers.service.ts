import type { CreateServerDto } from './dtos/create-server.dto.js';
import type { ServerResponseDto } from './dtos/server-response.dto.js';
import type { DefaultChannelData, ServersRepository } from './servers.repository.js';

const DEFAULT_CHANNELS: readonly DefaultChannelData[] = [
  { name: 'general', type: 'TEXT', position: 0, categoryId: null },
  { name: 'general-voice', type: 'VOICE', position: 1, categoryId: null },
];

export class ServersService {
  constructor(private readonly repository: ServersRepository) {}

  async create(userId: string, input: CreateServerDto): Promise<ServerResponseDto> {
    const server = await this.repository.createWithOwnerAndChannels({
      name: input.name,
      ownerId: userId,
      channels: DEFAULT_CHANNELS,
    });

    return {
      id: server.id,
      name: server.name,
      ownerId: server.ownerId,
      createdAt: server.createdAt.toISOString(),
      updatedAt: server.updatedAt.toISOString(),
    };
  }
}
