import { randomUUID } from 'node:crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { OwnershipTransferredEvent } from '../outbox/domain-event.js';
import {
  ownershipTransferCancelledEvents,
  ownershipTransferRejectedEvent,
  ownershipTransferRequestedEvent,
} from './ownership-events.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { CreateOwnershipTransferDto } from './dtos/create-ownership-transfer.dto.js';
import {
  toOwnershipTransferResponse,
  toUserOwnershipTransferItem,
  type OwnershipTransferResponseDto,
  type UserOwnershipTransfersResponseDto,
} from './dtos/ownership-transfer-response.dto.js';
import type {
  OwnershipRepository,
  OwnershipTransactionRepository,
} from './ownership.repository.js';

export interface CreateOwnershipTransferResult {
  created: boolean;
  transfer: OwnershipTransferResponseDto;
}

const isUniqueConstraintViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

export class OwnershipService {
  constructor(private readonly repository: OwnershipRepository) {}

  async listCurrentUserPending(userId: string): Promise<UserOwnershipTransfersResponseDto> {
    const records = await this.repository.findPendingUserTransfers(userId);
    return {
      data: records.map(toUserOwnershipTransferItem),
    };
  }

  private async validateRequest(
    repository: OwnershipTransactionRepository,
    serverId: string,
    ownerId: string,
    recipientId: string,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (server.ownerId !== ownerId) {
      throw new ForbiddenError('only the server owner can transfer ownership');
    }
    assertServerNotSuspended(server);
    if (recipientId === ownerId) {
      throw new BadRequestError('recipientId must be different from the current owner');
    }
    if (!(await repository.findMembership(serverId, recipientId))) {
      throw new ConflictError('recipient must be a current server member');
    }

    return repository.findPending(serverId);
  }

  private existingResult(
    pending: Awaited<ReturnType<OwnershipTransactionRepository['findPending']>>,
    recipientId: string,
  ): CreateOwnershipTransferResult | null {
    if (!pending) return null;
    if (pending.toUserId !== recipientId) {
      throw new ConflictError('another ownership transfer is already pending');
    }
    return { created: false, transfer: toOwnershipTransferResponse(pending) };
  }

  async create(
    serverId: string,
    ownerId: string,
    input: CreateOwnershipTransferDto,
  ): Promise<CreateOwnershipTransferResult> {
    try {
      return await this.repository.transaction(async (repository, outbox) => {
        const pending = await this.validateRequest(
          repository,
          serverId,
          ownerId,
          input.recipientId,
        );
        const existing = this.existingResult(pending, input.recipientId);
        if (existing) return existing;

        const transfer = await repository.createPending(serverId, ownerId, input.recipientId);
        // Solo si se creó de verdad: la repetida (200) no vuelve a avisar.
        await outbox.append([ownershipTransferRequestedEvent(transfer)]);
        return { created: true, transfer: toOwnershipTransferResponse(transfer) };
      });
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error;

      // Another request won the partial unique-index race. Re-read in a fresh
      // transaction and translate that expected race to the public contract.
      return this.repository.transaction(async (repository) => {
        const pending = await this.validateRequest(
          repository,
          serverId,
          ownerId,
          input.recipientId,
        );
        const existing = this.existingResult(pending, input.recipientId);
        if (existing) return existing;
        throw error;
      });
    }
  }

  async accept(
    serverId: string,
    transferId: string,
    currentUserId: string,
  ): Promise<OwnershipTransferResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const transfer = await repository.findTransfer(transferId);
      if (!transfer || transfer.serverId !== serverId) {
        throw new NotFoundError('ownership transfer not found');
      }

      if (currentUserId !== transfer.toUserId) {
        throw new ForbiddenError('only the intended recipient can accept the transfer');
      }

      // Durante la suspensión la transferencia queda PENDING, para retomarla al reactivar.
      const server = await repository.findServer(serverId);
      if (!server) {
        throw new NotFoundError('server not found');
      }
      assertServerNotSuspended(server);

      if (transfer.status === 'ACCEPTED') {
        return toOwnershipTransferResponse(transfer);
      }

      if (transfer.status === 'REJECTED' || transfer.status === 'CANCELLED') {
        throw new ConflictError('ownership transfer is no longer pending');
      }

      if (server.ownerId !== transfer.fromOwnerId) {
        throw new ConflictError('server owner has changed');
      }

      const recipientMembership = await repository.findMembership(serverId, transfer.toUserId);
      if (!recipientMembership) {
        throw new ConflictError('recipient is no longer a server member');
      }

      const now = new Date();
      await repository.updateServerOwner(serverId, transfer.toUserId);
      const updatedTransfer = await repository.updateTransferStatus(transferId, 'ACCEPTED', now);

      const event: OwnershipTransferredEvent = {
        eventId: randomUUID(),
        type: 'ownership.transferred',
        occurredAt: now,
        payload: {
          transferId: transfer.id,
          serverId: transfer.serverId,
          previousOwnerId: transfer.fromOwnerId,
          newOwnerId: transfer.toUserId,
          transferredAt: now.toISOString(),
          requestedAt: transfer.createdAt.toISOString(),
        },
      };

      await outbox.append([event]);

      return toOwnershipTransferResponse(updatedTransfer);
    });
  }

  async reject(
    serverId: string,
    transferId: string,
    currentUserId: string,
  ): Promise<OwnershipTransferResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const transfer = await repository.findTransfer(transferId);
      if (!transfer || transfer.serverId !== serverId) {
        throw new NotFoundError('ownership transfer not found');
      }

      if (currentUserId !== transfer.toUserId) {
        throw new ForbiddenError('only the intended recipient can reject the transfer');
      }

      const server = await repository.findServer(serverId);
      if (!server) {
        throw new NotFoundError('server not found');
      }
      assertServerNotSuspended(server);

      if (transfer.status === 'REJECTED') {
        return toOwnershipTransferResponse(transfer);
      }

      if (transfer.status === 'ACCEPTED' || transfer.status === 'CANCELLED') {
        throw new ConflictError('ownership transfer is no longer pending');
      }

      const now = new Date();
      const updatedTransfer = await repository.updateTransferStatus(transferId, 'REJECTED', now);
      await outbox.append([ownershipTransferRejectedEvent(updatedTransfer)]);
      return toOwnershipTransferResponse(updatedTransfer);
    });
  }

  async cancel(
    serverId: string,
    transferId: string,
    currentUserId: string,
  ): Promise<OwnershipTransferResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const transfer = await repository.findTransfer(transferId);
      if (!transfer || transfer.serverId !== serverId) {
        throw new NotFoundError('ownership transfer not found');
      }

      const server = await repository.findServer(serverId);
      if (!server) {
        throw new NotFoundError('server not found');
      }

      const isAuthorized =
        transfer.fromOwnerId === currentUserId && server.ownerId === currentUserId;

      if (!isAuthorized) {
        throw new ForbiddenError('only the server owner who initiated the transfer can cancel it');
      }
      assertServerNotSuspended(server);

      if (transfer.status === 'CANCELLED') {
        return toOwnershipTransferResponse(transfer);
      }

      if (transfer.status === 'ACCEPTED' || transfer.status === 'REJECTED') {
        throw new ConflictError('ownership transfer is no longer pending');
      }

      const now = new Date();
      const updatedTransfer = await repository.updateTransferStatus(transferId, 'CANCELLED', now);
      await outbox.append(ownershipTransferCancelledEvents([updatedTransfer], 'OWNER'));
      return toOwnershipTransferResponse(updatedTransfer);
    });
  }
}
