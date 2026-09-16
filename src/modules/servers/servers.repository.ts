import type { PrismaClient } from '../../generated/prisma/client.js';

export interface DefaultChannelData {
  name: string;
  type: 'TEXT' | 'VOICE';
  position: number;
  categoryId: null;
}

export interface CreateServerData {
  name: string;
  ownerId: string;
  channels: readonly DefaultChannelData[];
}

export interface CreatedServerRecord {
  id: string;
  name: string;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}

export class ServersRepository {
  constructor(private readonly db: PrismaClient) {}

  createWithOwnerAndChannels(data: CreateServerData): Promise<CreatedServerRecord> {
    return this.db.$transaction(async (tx) => {
      const server = await tx.server.create({
        data: {
          name: data.name,
          ownerId: data.ownerId,
        },
      });

      await tx.membership.create({
        data: {
          serverId: server.id,
          userId: data.ownerId,
        },
      });

      await tx.channel.createMany({
        data: data.channels.map((channel) => ({
          serverId: server.id,
          ...channel,
        })),
      });

      return server;
    });
  }
}
