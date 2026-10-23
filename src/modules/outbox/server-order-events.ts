import { randomUUID } from 'node:crypto';
import type { DomainEvent } from './domain-event.js';

export const serverOrderUpdatedEvent = (serverId: string): DomainEvent => ({
  eventId: randomUUID(),
  type: 'server.order.updated',
  occurredAt: new Date(),
  payload: { serverId },
});
