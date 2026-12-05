import { randomUUID } from 'node:crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { DomainEvent, MembershipRevokedEvent } from '../outbox/domain-event.js';
import { ownershipTransferCancelledEvents } from '../ownership/ownership-events.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { BanPermissionChecker } from './ban-permission-checker.js';
import type { BansRepository } from './bans.repository.js';
import { toBanResponse, type BanResponseDto } from './dtos/ban-response.dto.js';
import type { CreateBanDto } from './dtos/create-ban.dto.js';
import {
  encodeBanCursor,
  type ListBansInput,
  type ListBansResponseDto,
} from './dtos/list-bans.dto.js';

/** detail del 403 cuando el actor modera pero el objetivo tiene un rol igual o superior. */
export const BAN_TARGET_ROLE_TOO_HIGH_DETAIL = 'target has an equal or higher role';

export interface CreateBanResult {
  ban: BanResponseDto;
  created: boolean;
}

export class BansService {
  constructor(
    private readonly repository: BansRepository,
    private readonly permissionChecker: BanPermissionChecker,
  ) {}

  create(serverId: string, actorId: string, input: CreateBanDto): Promise<CreateBanResult> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const decision = await this.permissionChecker.canBan(
        actorId,
        input.userId,
        server,
        repository,
      );
      if (!decision.allowed) {
        throw new ForbiddenError(
          decision.reason === 'INSUFFICIENT_ROLE_HIERARCHY'
            ? BAN_TARGET_ROLE_TOO_HIGH_DETAIL
            : 'missing permission to ban members of this server',
        );
      }
      assertServerNotSuspended(server);
      // Invariantes que valen con o sin roles: nadie se banea a sí mismo ni banea al owner.
      if (input.userId === actorId) throw new BadRequestError('users cannot ban themselves');
      if (input.userId === server.ownerId) {
        throw new ConflictError('the server owner cannot be banned');
      }

      const { ban, created } = await repository.createBanIfAbsent(serverId, actorId, input);
      if (!created) return { ban: toBanResponse(ban), created: false };

      const cancelled = await repository.cancelPendingRecipientTransfer(
        serverId,
        input.userId,
        ban.createdAt,
      );
      const events: DomainEvent[] = [];
      const membership = await repository.findMembership(serverId, input.userId);
      if (membership && (await repository.deleteMembership(membership.id)).count === 1) {
        const event: MembershipRevokedEvent = {
          eventId: randomUUID(),
          type: 'membership.revoked',
          occurredAt: ban.createdAt,
          payload: {
            membershipId: membership.id,
            serverId,
            userId: input.userId,
            revokedAt: ban.createdAt.toISOString(),
            reason: 'BANNED',
          },
        };
        events.push(event);
      }
      // Aunque ya no fuera miembro: la transferencia hacia él igual se cancela.
      events.push(...ownershipTransferCancelledEvents(cancelled, 'RECIPIENT_BANNED'));
      if (events.length > 0) await outbox.append(events);

      return { ban: toBanResponse(ban), created: true };
    });
  }

  revoke(serverId: string, actorId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (!(await this.permissionChecker.canRevoke(actorId, server, repository))) {
        throw new ForbiddenError('missing permission to revoke bans of this server');
      }
      assertServerNotSuspended(server);
      if ((await repository.deleteBan(serverId, userId, actorId)).count === 0) {
        throw new NotFoundError('ban not found');
      }
    });
  }

  async list(
    serverId: string,
    actorId: string,
    input: ListBansInput,
  ): Promise<ListBansResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (!(await this.permissionChecker.canListBans(actorId, server, this.repository))) {
      throw new ForbiddenError('missing permission to view bans of this server');
    }
    assertServerNotSuspended(server);

    const rows = await this.repository.listBans(serverId, input);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);

    return {
      data: page.map(toBanResponse),
      nextCursor: hasMore && last ? encodeBanCursor(last) : null,
    };
  }
}
