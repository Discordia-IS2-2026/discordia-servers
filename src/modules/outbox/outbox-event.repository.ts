import type { DomainEvent } from './domain-event.js';

export interface OutboxEventRepository {
  append(events: readonly DomainEvent[]): Promise<void>;
}
