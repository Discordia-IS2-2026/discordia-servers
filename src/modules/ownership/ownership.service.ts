import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { CreateOwnershipTransferDto } from './dtos/create-ownership-transfer.dto.js';
import {
  toOwnershipTransferResponse,
  type OwnershipTransferResponseDto,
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
      return await this.repository.transaction(async (repository) => {
        const pending = await this.validateRequest(
          repository,
          serverId,
          ownerId,
          input.recipientId,
        );
        const existing = this.existingResult(pending, input.recipientId);
        if (existing) return existing;

        const transfer = await repository.createPending(serverId, ownerId, input.recipientId);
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
}
