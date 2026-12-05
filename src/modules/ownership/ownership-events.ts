import { randomUUID } from 'node:crypto';
import type {
  OwnershipTransferCancelledEvent,
  OwnershipTransferCancelReason,
  OwnershipTransferRejectedEvent,
  OwnershipTransferRequestedEvent,
} from '../outbox/domain-event.js';

/** Lo que hace falta de una fila de ownership_transfers para armar sus eventos. */
export interface OwnershipTransferRecord {
  id: string;
  serverId: string;
  fromOwnerId: string;
  toUserId: string;
  createdAt: Date;
  resolvedAt: Date | null;
}

const facts = (transfer: OwnershipTransferRecord) => ({
  transferId: transfer.id,
  serverId: transfer.serverId,
  fromOwnerId: transfer.fromOwnerId,
  toUserId: transfer.toUserId,
  requestedAt: transfer.createdAt.toISOString(),
});

/** resolvedAt de una transferencia recién resuelta (la fila ya lo tiene). */
const resolvedAtOf = (transfer: OwnershipTransferRecord): Date => {
  if (!transfer.resolvedAt) throw new Error('ownership transfer is not resolved');
  return transfer.resolvedAt;
};

/** Solo cuando la transferencia se creó de verdad (no en el 200 idempotente). */
export const ownershipTransferRequestedEvent = (
  transfer: OwnershipTransferRecord,
): OwnershipTransferRequestedEvent => ({
  eventId: randomUUID(),
  type: 'ownership.transfer.requested',
  occurredAt: transfer.createdAt,
  payload: facts(transfer),
});

export const ownershipTransferRejectedEvent = (
  transfer: OwnershipTransferRecord,
): OwnershipTransferRejectedEvent => {
  const resolvedAt = resolvedAtOf(transfer);
  return {
    eventId: randomUUID(),
    type: 'ownership.transfer.rejected',
    occurredAt: resolvedAt,
    payload: { ...facts(transfer), resolvedAt: resolvedAt.toISOString() },
  };
};

/** Un evento por transferencia cancelada (el dueño o el destinatario que se fue). */
export const ownershipTransferCancelledEvents = (
  transfers: readonly OwnershipTransferRecord[],
  reason: OwnershipTransferCancelReason,
): OwnershipTransferCancelledEvent[] =>
  transfers.map((transfer) => {
    const resolvedAt = resolvedAtOf(transfer);
    return {
      eventId: randomUUID(),
      type: 'ownership.transfer.cancelled',
      occurredAt: resolvedAt,
      payload: { ...facts(transfer), resolvedAt: resolvedAt.toISOString(), reason },
    };
  });
