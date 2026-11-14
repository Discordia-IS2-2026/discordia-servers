import type { DomainEvent } from './domain-event.js';

export interface OutboxEventRepository {
  append(events: readonly DomainEvent[]): Promise<void>;
}

/** Outbox con eventos diferidos: se publican recién a partir de `availableAt`. */
export interface ScheduledOutboxEventRepository extends OutboxEventRepository {
  appendScheduled(event: DomainEvent, availableAt: Date): Promise<void>;
}
