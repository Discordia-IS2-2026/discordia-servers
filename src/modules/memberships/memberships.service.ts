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
import type { ResolveMentionsResponseDto } from './dtos/resolve-mentions.dto.js';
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

    const rows = await this.repository.listMemberships(serverId, input);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);

    return {
      data: page.map(toMemberResponse),
      nextCursor: hasMore && last ? encodeMembershipCursor(last) : null,
    };
  }

  /**
   * Intersección de `userIds` con los miembros reales del servidor. El owner
   * también califica porque tiene su propia Membership. No notifica a nadie: es
   * la validación que Messaging usa al enviar un mensaje con menciones.
   */
  async resolveMentions(serverId: string, userIds: string[]): Promise<ResolveMentionsResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');

    const rows = await this.repository.listMemberIds(serverId, userIds);
    const members = new Set(rows.map((row) => row.userId));
    // Preserva el orden pedido (ya deduplicado por el parser) para que la respuesta sea determinista.
    return { userIds: userIds.filter((userId) => members.has(userId)) };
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
