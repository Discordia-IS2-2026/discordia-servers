import { randomUUID } from 'node:crypto';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { InitialServerDomainEvent } from '../outbox/domain-event.js';
import { serverDeletionEvents } from '../outbox/deletion-events.js';
import type { CreateServerDto } from './dtos/create-server.dto.js';
import type { CommonServersResponseDto } from './dtos/common-servers-response.dto.js';
import type { ServerListResponseDto } from './dtos/server-list-response.dto.js';
import type { ServerResponseDto } from './dtos/server-response.dto.js';
import { assertServerNotSuspended, serverStatus } from './server-suspension.js';
import type { DefaultChannelData, ServersRepository } from './servers.repository.js';

const DEFAULT_CHANNELS: readonly DefaultChannelData[] = [
  { name: 'general', type: 'TEXT', position: 0, categoryId: null },
  { name: 'general-voice', type: 'VOICE', position: 1, categoryId: null },
];

export class ServersService {
  constructor(private readonly repository: ServersRepository) {}

  async delete(serverId: string, userId: string, confirmationName: string): Promise<void> {
    await this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can delete the server');
      // Borrarlo durante la suspensión destruiría el contenido que se está investigando.
      assertServerNotSuspended(server);
      if (confirmationName !== server.name)
        throw new BadRequestError('confirmationName must match the server name exactly');
      const channels = await repository.listChannels(serverId);
      await repository.deleteServer(serverId);
      await outbox.append(serverDeletionEvents(serverId, channels, userId, new Date()));
    });
    await this.repository.pruneDeletedServerEvents(serverId);
  }

  async listForUser(userId: string): Promise<ServerListResponseDto> {
    const memberships = await this.repository.listForUser(userId);
    // Los suspendidos se siguen listando (con su estado) para que el cliente los muestre.
    return {
      data: memberships.map(({ server: { suspendedAt, ...server } }) => ({
        ...server,
        status: serverStatus({ suspendedAt }),
      })),
    };
  }

  /** Servidores en comun entre el viewer y otro usuario (CA1). */
  async listCommonWith(
    viewerId: string,
    targetUserId: string,
  ): Promise<CommonServersResponseDto> {
    const rows = await this.repository.listCommonServers(viewerId, targetUserId);
    return { data: rows.map(({ server }) => server) };
  }

  create(userId: string, input: CreateServerDto): Promise<ServerResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.createServer(input.name, userId, input.iconUrl ?? null);
      const membership = await repository.createMembership(server.id, userId);
      await repository.createChannels(server.id, DEFAULT_CHANNELS);

      const events: InitialServerDomainEvent[] = [
        {
          eventId: randomUUID(),
          type: 'server.created',
          occurredAt: server.createdAt,
          payload: {
            serverId: server.id,
            name: server.name,
            iconUrl: server.iconUrl,
            ownerId: server.ownerId,
            createdAt: server.createdAt.toISOString(),
          },
        },
        {
          eventId: randomUUID(),
          type: 'membership.added',
          occurredAt: membership.joinedAt,
          payload: {
            membershipId: membership.id,
            serverId: membership.serverId,
            userId: membership.userId,
            joinedAt: membership.joinedAt.toISOString(),
          },
        },
      ];
      await outbox.append(events);

      return {
        id: server.id,
        name: server.name,
        iconUrl: server.iconUrl,
        ownerId: server.ownerId,
        createdAt: server.createdAt.toISOString(),
        updatedAt: server.updatedAt.toISOString(),
      };
    });
  }
}
