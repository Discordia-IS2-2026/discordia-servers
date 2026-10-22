import { randomUUID } from 'node:crypto';
import type { Invitation } from '../../generated/prisma/client.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type {
  InvitationCreatedEvent,
  InvitationRevokedEvent,
  MembershipAddedEvent,
} from '../outbox/domain-event.js';
import type { CreateInvitationDto } from './dtos/create-invitation.dto.js';
import type { InvitationPreviewResponseDto } from './dtos/invitation-preview-response.dto.js';
import type { InvitationResponseDto } from './dtos/invitation-response.dto.js';
import type { JoinInvitationResponseDto } from './dtos/join-invitation-response.dto.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { InvitationCodeGenerator } from './invitation-code-generator.js';
import { isInvitationActive } from './invitation-validity.js';
import type { InvitePermissionChecker } from './invite-permission-checker.js';
import type { InvitationsRepository } from './invitations.repository.js';
import type { ServerBanChecker } from './server-ban-checker.js';

const MAX_CODE_COLLISION_RETRIES = 3;

const toResponse = (invitation: Invitation): InvitationResponseDto => ({
  id: invitation.id,
  serverId: invitation.serverId,
  code: invitation.code,
  createdBy: invitation.createdBy,
  expiresAt: invitation.expiresAt?.toISOString() ?? null,
  maxUses: invitation.maxUses,
  uses: invitation.uses,
  revokedAt: invitation.revokedAt?.toISOString() ?? null,
  createdAt: invitation.createdAt.toISOString(),
});

const isInvitationCodeCollision = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'P2002') {
    return false;
  }
  if (!('meta' in error) || typeof error.meta !== 'object' || error.meta === null) return false;
  const target = 'target' in error.meta ? error.meta.target : undefined;
  return Array.isArray(target) && target.includes('code');
};

export class InvitationsService {
  constructor(
    private readonly repository: InvitationsRepository,
    private readonly permissionChecker: InvitePermissionChecker,
    private readonly codeGenerator: InvitationCodeGenerator,
    private readonly banChecker: ServerBanChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async preview(code: string): Promise<InvitationPreviewResponseDto> {
    const invitation = await this.repository.findPreviewByCode(code);
    if (!invitation || !isInvitationActive(invitation, this.now())) {
      throw new NotFoundError('invitation is invalid or unavailable');
    }
    assertServerNotSuspended(invitation.server);

    return {
      serverId: invitation.server.id,
      serverName: invitation.server.name,
      serverIconUrl: invitation.server.iconUrl,
    };
  }

  async create(
    serverId: string,
    userId: string,
    input: CreateInvitationDto,
  ): Promise<InvitationResponseDto> {
    const now = this.now();
    if (input.expiresAt !== null && input.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestError('expiresAt must be in the future');
    }
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (!(await this.permissionChecker.canGenerateInvite(userId, serverId))) {
      throw new ForbiddenError('user cannot generate invitations for this server');
    }
    assertServerNotSuspended(server);

    for (let retry = 0; retry <= MAX_CODE_COLLISION_RETRIES; retry++) {
      const code = this.codeGenerator.generate();
      try {
        return await this.repository.transaction(async (repository, outbox) => {
          // Revalidate against the same serializable snapshot as the business write.
          if (!(await this.permissionChecker.canGenerateInvite(userId, serverId, repository))) {
            throw new ForbiddenError('user cannot generate invitations for this server');
          }
          const invitation = await repository.create(serverId, userId, code, input);
          const event: InvitationCreatedEvent = {
            eventId: randomUUID(),
            type: 'invitation.created',
            occurredAt: invitation.createdAt,
            payload: {
              invitationId: invitation.id,
              serverId: invitation.serverId,
              createdBy: invitation.createdBy,
              expiresAt: invitation.expiresAt?.toISOString() ?? null,
              maxUses: invitation.maxUses,
              createdAt: invitation.createdAt.toISOString(),
            },
          };
          await outbox.append([event]);
          return toResponse(invitation);
        });
      } catch (error) {
        if (retry < MAX_CODE_COLLISION_RETRIES && isInvitationCodeCollision(error)) continue;
        throw error;
      }
    }

    throw new Error('invitation code generation exhausted');
  }

  async revoke(
    serverId: string,
    invitationId: string,
    userId: string,
  ): Promise<InvitationResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (!(await this.permissionChecker.canRevokeInvite(userId, serverId))) {
      throw new ForbiddenError('user cannot revoke invitations for this server');
    }
    assertServerNotSuspended(server);

    return this.repository.transaction(async (repository, outbox) => {
      const revokedAt = this.now();
      const result = await repository.revokeIfActive(invitationId, serverId, revokedAt);
      const invitation = await repository.findByServer(invitationId, serverId);
      if (!invitation) throw new NotFoundError('invitation not found');

      if (result.count === 1) {
        const event: InvitationRevokedEvent = {
          eventId: randomUUID(),
          type: 'invitation.revoked',
          occurredAt: revokedAt,
          payload: {
            invitationId: invitation.id,
            serverId: invitation.serverId,
            revokedBy: userId,
            revokedAt: revokedAt.toISOString(),
          },
        };
        await outbox.append([event]);
      }

      return toResponse(invitation);
    });
  }

  join(code: string, userId: string): Promise<JoinInvitationResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const invitation = await repository.findByCode(code);
      if (!invitation) throw new NotFoundError('invitation is invalid or unavailable');
      // Dentro de la transacción: una suspensión concurrente no deja entrar a nadie nuevo.
      const server = await repository.findServer(invitation.serverId);
      if (server) assertServerNotSuspended(server);

      const existingMembership = await repository.findMembership(invitation.serverId, userId);
      if (existingMembership) {
        if (await this.banChecker.isBanned(userId, invitation.serverId, repository)) {
          throw new ForbiddenError('user is banned from this server');
        }
        return { serverId: invitation.serverId, alreadyMember: true };
      }

      if (!isInvitationActive(invitation, this.now())) {
        throw new NotFoundError('invitation is invalid or unavailable');
      }
      if (await this.banChecker.isBanned(userId, invitation.serverId, repository)) {
        throw new ForbiddenError('user is banned from this server');
      }

      const { membership, created } = await repository.createMembershipIfAbsent(
        invitation.serverId,
        userId,
      );
      if (!created) return { serverId: invitation.serverId, alreadyMember: true };

      // Only a newly persisted membership receives the current default role.
      // Existing members (including idempotent joins) are never retroactively changed.
      if (server?.defaultRoleId)
        await repository.assignDefaultRole(membership.id, server.defaultRoleId);

      await repository.incrementUses(invitation.id);
      const event: MembershipAddedEvent = {
        eventId: randomUUID(),
        type: 'membership.added',
        occurredAt: membership.joinedAt,
        payload: {
          membershipId: membership.id,
          serverId: membership.serverId,
          userId: membership.userId,
          joinedAt: membership.joinedAt.toISOString(),
        },
      };
      await outbox.append([event]);

      return { serverId: invitation.serverId, alreadyMember: false };
    });
  }
}
