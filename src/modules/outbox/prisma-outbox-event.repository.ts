import type { Prisma } from '../../generated/prisma/client.js';
import type { DomainEvent } from './domain-event.js';
import type {
  OutboxEventRepository,
  ScheduledOutboxEventRepository,
} from './outbox-event.repository.js';

export class PrismaOutboxEventRepository
  implements OutboxEventRepository, ScheduledOutboxEventRepository
{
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

  /**
   * Encola un evento que el relay recién publica a partir de `availableAt`.
   * Reutiliza `nextRetryAt`: el relay solo toma filas con
   * `nextRetryAt IS NULL OR nextRetryAt <= CURRENT_TIMESTAMP` (outbox-relay.ts),
   * así que una fila futura no se publica ni bloquea a las demás. `attempts`
   * queda en 0: no cuenta como un reintento fallido, y el relay no tiene tope
   * de intentos (solo lo usa para calcular el backoff si la publicación falla).
   */
  async appendScheduled(event: DomainEvent, availableAt: Date): Promise<void> {
    await this.tx.outboxEvent.create({
      data: {
        id: event.eventId,
        type: event.type,
        payload: event.payload as Prisma.InputJsonValue,
        occurredAt: event.occurredAt,
        publishedAt: null,
        attempts: 0,
        nextRetryAt: availableAt,
      },
    });
  }
}
