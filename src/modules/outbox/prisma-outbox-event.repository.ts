import type { Prisma } from '../../generated/prisma/client.js';
import type { DomainEvent } from './domain-event.js';
import type { OutboxEventRepository } from './outbox-event.repository.js';

export class PrismaOutboxEventRepository implements OutboxEventRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async append(events: readonly DomainEvent[]): Promise<void> {
    await this.tx.outboxEvent.createMany({
      data: events.map((event) => ({
        id: event.eventId,
        type: event.type,
        payload: event.payload as Prisma.InputJsonValue,
        occurredAt: event.occurredAt,
        publishedAt: null,
        attempts: 0,
        nextRetryAt: null,
      })),
    });
  }
}
