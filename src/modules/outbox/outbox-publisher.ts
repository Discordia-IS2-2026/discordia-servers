import type { DomainEvent } from './domain-event.js';

export interface OutboxPublisher {
  publish(event: DomainEvent): Promise<void>;
}
