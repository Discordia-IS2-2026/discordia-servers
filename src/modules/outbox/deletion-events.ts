import { randomUUID } from 'node:crypto';
import type { DomainEvent } from './domain-event.js';

export const channelDeletedEvent = (
  serverId: string,
  channelId: string,
  deletedBy: string,
  occurredAt: Date,
): DomainEvent => ({
  eventId: randomUUID(),
  type: 'channel.deleted',
  occurredAt,
  payload: { serverId, channelId, deletedBy, deletedAt: occurredAt.toISOString() },
});
