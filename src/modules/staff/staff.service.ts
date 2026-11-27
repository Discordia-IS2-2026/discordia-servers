import { randomUUID } from 'node:crypto';
import { BadRequestError, ConflictError, NotFoundError } from '../../http/errors.js';
import { serverDeletionEvents } from '../outbox/deletion-events.js';
import type { ServerReactivatedEvent, ServerSuspendedEvent } from '../outbox/domain-event.js';
import { isServerSuspended } from '../servers/server-suspension.js';
import {
  encodeStaffServerCursor,
  toStaffServerResponse,
  type ListStaffServersInput,
  type ListStaffServersResponseDto,
  type StaffServerResponseDto,
} from './dtos/list-staff-servers.dto.js';
import {
  toStaffServerSuspensionResponse,
  type ListStaffServerSuspensionsResponseDto,
} from './dtos/staff-server-suspension.dto.js';
import type { DeleteStaffServerDto } from './dtos/delete-staff-server.dto.js';
import type { SuspendServerDto } from './dtos/suspend-server.dto.js';
import type { StaffRepository } from './staff.repository.js';

export class StaffService {
  constructor(
    private readonly repository: StaffRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  userDossier(userId: string) {
    return this.repository.userDossier(userId);
  }

  async serverDossier(serverId: string) {
    const dossier = await this.repository.serverDossier(serverId);
    if (!dossier) throw new NotFoundError('server not found');
    return {
      ...dossier,
      server: toStaffServerResponse(dossier.server),
      suspensions: dossier.suspensions.map(toStaffServerSuspensionResponse),
    };
  }

  async listServers(input: ListStaffServersInput): Promise<ListStaffServersResponseDto> {
    const rows = await this.repository.listServers(input);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);

    return {
      data: page.map(toStaffServerResponse),
      nextCursor: hasMore && last ? encodeStaffServerCursor(last) : null,
    };
  }

  /**
   * Bloquea el servidor sin tocar membresías ni contenido. En la misma transacción
   * queda server.suspended en la outbox: messaging, voice, notifications y los
   * clientes de tiempo real cortan el acceso que ya estaba abierto.
   */
  suspend(
    serverId: string,
    staffId: string,
    input: SuspendServerDto,
  ): Promise<StaffServerResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (isServerSuspended(server)) throw new ConflictError('server is already suspended');

      const suspendedAt = this.now();
      const suspension = await repository.suspend(serverId, staffId, input.reason, suspendedAt);
      const channels = await repository.listChannelIds(serverId);
      const event: ServerSuspendedEvent = {
        eventId: randomUUID(),
        type: 'server.suspended',
        occurredAt: suspendedAt,
        payload: {
          serverId,
          suspensionId: suspension.id,
          suspendedBy: staffId,
          suspendedAt: suspendedAt.toISOString(),
          reason: input.reason,
          channelIds: channels.map(({ id }) => id),
        },
      };
      await outbox.append([event]);

      return toStaffServerResponse(await repository.findStaffServer(serverId));
    });
  }

  /**
   * Levanta la suspensión. Como suspender no borró nada, alcanza con limpiar el
   * estado: las membresías, canales e invitaciones siguen siendo los mismos.
   */
  reactivate(serverId: string, staffId: string): Promise<StaffServerResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (!isServerSuspended(server)) throw new ConflictError('server is not suspended');

      const reactivatedAt = this.now();
      const suspension = await repository.reactivate(serverId, staffId, reactivatedAt);
      const event: ServerReactivatedEvent = {
        eventId: randomUUID(),
        type: 'server.reactivated',
        occurredAt: reactivatedAt,
        payload: {
          serverId,
          suspensionId: suspension.id,
          reactivatedBy: staffId,
          reactivatedAt: reactivatedAt.toISOString(),
        },
      };
      await outbox.append([event]);

      return toStaffServerResponse(await repository.findStaffServer(serverId));
    });
  }

  /**
   * Borrado permanente por incumplir los términos, sin depender del owner. Se
   * permite aunque esté suspendido: es el paso natural después de investigarlo.
   * En una sola transacción: auditoría, borrado físico (canales, categorías y,
   * en cascada, membresías, invitaciones, bans, transferencias y suspensiones) y
   * los mismos eventos que el borrado del owner, para que messaging, voice,
   * notifications y realtime limpien lo suyo.
   */
  async deleteServer(
    serverId: string,
    staffId: string,
    input: DeleteStaffServerDto,
  ): Promise<void> {
    await this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServerForDeletion(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (input.confirmationName !== server.name) {
        throw new BadRequestError('confirmationName must match the server name exactly');
      }

      const deletedAt = this.now();
      const channels = await repository.listChannelsForDeletion(serverId);
      await repository.recordDeletion({
        serverId,
        serverName: server.name,
        ownerId: server.ownerId,
        reason: input.reason,
        deletedBy: staffId,
        deletedAt,
      });
      await repository.deleteServer(serverId);
      await outbox.append(serverDeletionEvents(serverId, channels, staffId, deletedAt));
    });
    await this.repository.pruneDeletedServerEvents(serverId);
  }

  async listSuspensions(serverId: string): Promise<ListStaffServerSuspensionsResponseDto> {
    if (!(await this.repository.serverExists(serverId))) {
      throw new NotFoundError('server not found');
    }
    const rows = await this.repository.listSuspensions(serverId);
    return { data: rows.map(toStaffServerSuspensionResponse) };
  }
}
