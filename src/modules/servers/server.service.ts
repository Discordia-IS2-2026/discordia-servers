import type { PrismaClient } from '../../generated/prisma/client.js';
import type { CreateServerDto } from './dto/create-server.dto.js';
import type { ServerResponseDto } from './dto/server-response.dto.js';
import { createServerWithOwnerAndChannels, type DefaultChannelData } from './server.repository.js';

const DEFAULT_CHANNELS: readonly DefaultChannelData[] = [
  { name: 'general', type: 'TEXT', position: 0, categoryId: null },
  { name: 'general-voice', type: 'VOICE', position: 1, categoryId: null },
];

export const createServer = async (
  db: PrismaClient,
  userId: string,
  input: CreateServerDto,
): Promise<ServerResponseDto> => {
  const server = await createServerWithOwnerAndChannels(db, {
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
};
