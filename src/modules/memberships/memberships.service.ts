import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { MembershipRevokedEvent } from '../outbox/domain-event.js';
import type { LeaveServerResponseDto } from './dtos/leave-server-response.dto.js';
import {
  encodeMembershipCursor,
  toMemberResponse,
  type ListMembersInput,
  type ListMembersResponseDto,
} from './dtos/list-members.dto.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { MembershipsRepository } from './memberships.repository.js';

export class MembershipsService {
  constructor(private readonly repository: MembershipsRepository) {}

  async list(
    serverId: string,
    currentUserId: string,
    input: ListMembersInput,
  ): Promise<ListMembersResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');

    const isMember =
      server.ownerId === currentUserId ||
      (await this.repository.findMembership(serverId, currentUserId)) !== null;

    if (!isMember) {
      throw new ForbiddenError('only server members can view members');
    }
    assertServerNotSuspended(server);

    const rows = await this.repository.listMemberships(serverId, input);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);

    return {
      data: page.map(toMemberResponse),
      nextCursor: hasMore && last ? encodeMembershipCursor(last) : null,
    };
  }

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
      // La membresía tiene que seguir intacta para cuando se levante la suspensión.
      assertServerNotSuspended(server);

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
