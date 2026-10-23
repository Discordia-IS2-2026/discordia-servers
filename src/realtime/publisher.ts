import type { DomainEvent } from '../modules/outbox/domain-event.js';
import type { OutboxPublisher } from '../modules/outbox/outbox-publisher.js';
import { isUuid } from '../http/identity.js';

const notifications = new Set([
  'server.order.updated',
  'channel.deleted',
  'membership.revoked',
  'server.deleted',
  // Cierran las suscripciones del servidor (beforePublish) y avisan a los clientes
  // para que vuelvan a pedir el estado: 403 al suspender, acceso normal al reactivar.
  'server.suspended',
  'server.reactivated',
]);

/** Publish directly to the client exchange; no Servers consumer or Socket.IO relay. */
export class ServerEventsPublisher implements OutboxPublisher {
  constructor(
    private readonly integrations: OutboxPublisher,
    private readonly clients: OutboxPublisher,
    private readonly beforePublish: (serverId: string) => Promise<void>,
  ) {}
  async publish(event: DomainEvent): Promise<void> {
    if (notifications.has(event.type)) {
      const serverId = event.payload.serverId;
      if (!isUuid(serverId)) throw new Error('realtime event requires a valid serverId');
      await this.beforePublish(serverId);
      await this.clients.publish({
        eventId: event.eventId,
        occurredAt: event.occurredAt,
        type: 'server.order.updated',
        payload: { serverId },
      });
    }
    // Chat integration retries must not hold back list invalidations or revocation.
    if (event.type !== 'server.order.updated') await this.integrations.publish(event);
  }
}
