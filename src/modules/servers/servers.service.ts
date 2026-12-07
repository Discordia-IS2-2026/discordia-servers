import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { InitialServerDomainEvent, ServerUpdatedEvent } from '../outbox/domain-event.js';
import { requireServerAdministration } from '../roles/server-administration.js';
import { serverDeletionEvents } from '../outbox/deletion-events.js';
import type { CreateServerDto } from './dtos/create-server.dto.js';
import type { CommonServersResponseDto } from './dtos/common-servers-response.dto.js';
import type { ServerListResponseDto } from './dtos/server-list-response.dto.js';
import type { ServerResponseDto } from './dtos/server-response.dto.js';
import {
  UPDATABLE_SERVER_FIELDS,
  type UpdatableServerField,
  type UpdateServerDto,
} from './dtos/update-server.dto.js';
import { canUseServerBanner, CUSTOM_BANNER_LOCKED } from './server-banner.js';
import { assertServerNotSuspended, serverStatus } from './server-suspension.js';
import type {
  DefaultChannelData,
  ServersRepository,
  ServersTransactionRepository,
} from './servers.repository.js';
import {
  DEFAULT_SERVER_TEMPLATE,
  SERVER_TEMPLATES,
  type ServerTemplateId,
} from './servers.templates.js';

/**
 * Crea las categorías y canales de la plantilla. Las posiciones siguen la misma
 * regla que la creación manual: las categorías se numeran 0..n en el servidor y
 * los canales 0..n dentro de su grupo (servidor + categoría, o sin categoría).
 */
const createTemplateStructure = async (
  repository: ServersTransactionRepository,
  serverId: string,
  templateId: ServerTemplateId,
) => {
  const template = SERVER_TEMPLATES[templateId];
  const channels: DefaultChannelData[] = template.uncategorized.map((channel, position) => ({
    ...channel,
    position,
    categoryId: null,
  }));
  for (const [categoryPosition, category] of template.categories.entries()) {
    const categoryId = await repository.createCategory(serverId, category.name, categoryPosition);
    channels.push(
      ...category.channels.map((channel, position) => ({ ...channel, position, categoryId })),
    );
  }
  await repository.createChannels(serverId, channels);
};

type ServerRow = {
  id: string;
  name: string;
  iconUrl: string | null;
  bannerUrl: string | null;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
};

const toServerResponse = (server: ServerRow): ServerResponseDto => ({
  id: server.id,
  name: server.name,
  iconUrl: server.iconUrl,
  bannerUrl: server.bannerUrl,
  ownerId: server.ownerId,
  createdAt: server.createdAt.toISOString(),
  updatedAt: server.updatedAt.toISOString(),
});

export const serverUpdatedEvent = (
  server: ServerRow,
  changedFields: UpdatableServerField[],
  updatedBy: string,
): ServerUpdatedEvent => ({
  eventId: randomUUID(),
  type: 'server.updated',
  occurredAt: server.updatedAt,
  payload: {
    serverId: server.id,
    name: server.name,
    iconUrl: server.iconUrl,
    bannerUrl: server.bannerUrl,
    changedFields,
    updatedBy,
    updatedAt: server.updatedAt.toISOString(),
  },
});

export class ServersService {
  constructor(
    private readonly repository: ServersRepository,
    private readonly logger: Pick<Logger, 'info'> = { info: () => undefined },
  ) {}

  /**
   * Partial settings edit (SCRUM-53). Same authority as channel administration:
   * owner or ADMINISTRATOR, and not while suspended. A no-op edit (same values)
   * writes nothing and publishes nothing.
   */
  async update(
    serverId: string,
    userId: string,
    input: UpdateServerDto,
  ): Promise<ServerResponseDto> {
    const { server, changedFields } = await this.repository.transaction(
      async (repository, outbox) => {
        const current = await requireServerAdministration(
          repository,
          serverId,
          userId,
          'only the server owner or an administrator can edit the server',
        );
        if (
          input.bannerUrl &&
          input.bannerUrl !== current.bannerUrl &&
          !canUseServerBanner(await repository.countActiveBoosts(serverId))
        )
          throw new ForbiddenError(
            'custom banners need boost level 2 (15 boosts)',
            CUSTOM_BANNER_LOCKED,
          );
        const changed = UPDATABLE_SERVER_FIELDS.filter(
          (field) => input[field] !== undefined && input[field] !== current[field],
        );
        if (!changed.length) return { server: current, changedFields: changed };
        const updated = await repository.updateServer(
          serverId,
          Object.fromEntries(changed.map((field) => [field, input[field]])),
        );
        await outbox.append([serverUpdatedEvent(updated, changed, userId)]);
        return { server: updated, changedFields: changed };
      },
    );
    // After commit: a retried serializable transaction must not log twice.
    if (changedFields.length)
      this.logger.info({ serverId, userId, changedFields }, 'server settings updated');
    return toServerResponse(server);
  }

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
  async listCommonWith(viewerId: string, targetUserId: string): Promise<CommonServersResponseDto> {
    const rows = await this.repository.listCommonServers(viewerId, targetUserId);
    return { data: rows.map(({ server }) => server) };
  }

  create(userId: string, input: CreateServerDto): Promise<ServerResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.createServer(input.name, userId, input.iconUrl ?? null);
      const membership = await repository.createMembership(server.id, userId);
      await createTemplateStructure(
        repository,
        server.id,
        input.template ?? DEFAULT_SERVER_TEMPLATE,
      );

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

      return toServerResponse(server);
    });
  }
}
