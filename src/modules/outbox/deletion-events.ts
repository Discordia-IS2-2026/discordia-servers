import { randomUUID } from 'node:crypto';
import type { DomainEvent } from './domain-event.js';

// channelCreatedAt es aditivo: messaging lo usa para acotar los buckets mensuales
// que purga. Un consumidor que no lo conoce lo ignora.
export const channelDeletedEvent = (
  serverId: string,
  channelId: string,
  deletedBy: string,
  occurredAt: Date,
  channelCreatedAt?: Date,
): DomainEvent => ({
  eventId: randomUUID(),
  type: 'channel.deleted',
  occurredAt,
  payload: {
    serverId,
    channelId,
    deletedBy,
    deletedAt: occurredAt.toISOString(),
    ...(channelCreatedAt ? { channelCreatedAt: channelCreatedAt.toISOString() } : {}),
  },
});

/**
 * Eventos de un borrado de servidor, lo pida el owner o el staff: un
 * channel.deleted por canal (messaging no conoce la relación canal → servidor)
 * y un server.deleted. El motivo del staff no viaja: es información interna.
 */
export const serverDeletionEvents = (
  serverId: string,
  channels: readonly { id: string; createdAt: Date }[],
  deletedBy: string,
  occurredAt: Date,
): DomainEvent[] => [
  ...channels.map(({ id, createdAt }) =>
    channelDeletedEvent(serverId, id, deletedBy, occurredAt, createdAt),
  ),
  {
    eventId: randomUUID(),
    type: 'server.deleted',
    occurredAt,
    payload: { serverId, deletedBy, deletedAt: occurredAt.toISOString() },
  },
];
