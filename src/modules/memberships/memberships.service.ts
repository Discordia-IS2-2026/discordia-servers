import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from '../../http/errors.js';
import type { MembershipRevokedEvent } from '../outbox/domain-event.js';
import type { LeaveServerResponseDto } from './dtos/leave-server-response.dto.js';
import type { MembershipsRepository } from './memberships.repository.js';

export class MembershipsService {
  constructor(private readonly repository: MembershipsRepository) {}

  leave(serverId: string, userId: string): Promise<LeaveServerResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId === userId) {
        throw new ConflictError(
          'the server owner must transfer ownership or delete the server before leaving',
        );
      }

      const membership = await repository.findMembership(serverId, userId);
      if (!membership) return { serverId, leftNow: false };

      const revokedAt = new Date();
      const deletion = await repository.deleteMembership(membership.id);
      if (deletion.count === 0) return { serverId, leftNow: false };
      await repository.cancelPendingRecipientTransfer(serverId, userId, revokedAt);

      const event: MembershipRevokedEvent = {
        eventId: randomUUID(),
        type: 'membership.revoked',
        occurredAt: revokedAt,
        payload: {
          membershipId: membership.id,
          serverId,
          userId,
          revokedAt: revokedAt.toISOString(),
          reason: 'LEFT',
        },
      };
      await outbox.append([event]);

      return { serverId, leftNow: true };
    });
  }
}
