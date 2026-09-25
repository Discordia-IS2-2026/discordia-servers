import type { PrismaClient } from '../../generated/prisma/client.js';
import { loggerFor } from '../../logging/logger.js';
import type { DomainEvent, JsonObject } from './domain-event.js';
import type { OutboxPublisher } from './outbox-publisher.js';

const logger = loggerFor('outbox-relay');

interface PendingEvent {
  id: string;
  type: string;
  payload: JsonObject;
  occurredAt: Date;
  attempts: number;
}

export class OutboxRelay {
  private stopped = true;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;

  constructor(
    private readonly db: PrismaClient,
    private readonly publisher: OutboxPublisher,
    private readonly pollIntervalMs = 1000,
  ) {}

  // The row lock prevents concurrent replicas from publishing the same row at once.
  // A crash after broker confirmation still permits redelivery: consumers must be idempotent.
  async publishNext(): Promise<boolean> {
    return this.db.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<PendingEvent[]>`
          SELECT "id", "type", "payload", "occurredAt", "attempts"
          FROM "OutboxEvent"
          WHERE "publishedAt" IS NULL
            AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= CURRENT_TIMESTAMP)
          ORDER BY "createdAt", "id"
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        `;
        if (!row) return false;

        const event: DomainEvent = {
          eventId: row.id,
          type: row.type,
          occurredAt: row.occurredAt,
          payload: row.payload,
        };
        try {
          await this.publisher.publish(event);
        } catch (error) {
          const delayMs = Math.min(300_000, 1000 * 2 ** Math.min(row.attempts, 9));
          await tx.outboxEvent.update({
            where: { id: row.id },
            data: {
              attempts: { increment: 1 },
              nextRetryAt: new Date(Date.now() + delayMs),
            },
          });
          logger.warn({ err: error, eventId: row.id, delayMs }, 'publication deferred');
          return true;
        }

        await tx.outboxEvent.update({
          where: { id: row.id },
          data: { publishedAt: new Date(), nextRetryAt: null, attempts: { increment: 1 } },
        });
        return true;
      },
      { timeout: 30_000 },
    );
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.running = this.drain();
    }, delayMs);
  }

  private async drain(): Promise<void> {
    try {
      for (let count = 0; count < 50 && !this.stopped; count++) {
        if (!(await this.publishNext())) break;
      }
    } catch (error) {
      logger.error({ err: error }, 'outbox polling failed; will retry');
    } finally {
      if (!this.stopped) this.schedule(this.pollIntervalMs);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
