import { randomUUID } from 'node:crypto';
import type { Invitation } from '../../generated/prisma/client.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { InvitationCreatedEvent, InvitationRevokedEvent } from '../outbox/domain-event.js';
import type { CreateInvitationDto } from './dtos/create-invitation.dto.js';
import type { InvitationResponseDto } from './dtos/invitation-response.dto.js';
import type { InvitationCodeGenerator } from './invitation-code-generator.js';
import type { InvitePermissionChecker } from './invite-permission-checker.js';
import type { InvitationsRepository } from './invitations.repository.js';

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
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(
    serverId: string,
    userId: string,
    input: CreateInvitationDto,
  ): Promise<InvitationResponseDto> {
    const now = this.now();
    if (input.expiresAt !== null && input.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestError('expiresAt must be in the future');
    }
    if (!(await this.repository.serverExists(serverId)))
      throw new NotFoundError('server not found');
    if (!(await this.permissionChecker.canGenerateInvite(userId, serverId))) {
      throw new ForbiddenError('user cannot generate invitations for this server');
    }

    for (let retry = 0; retry <= MAX_CODE_COLLISION_RETRIES; retry++) {
      const code = this.codeGenerator.generate();
      try {
        return await this.repository.transaction(async (repository, outbox) => {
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
    if (!(await this.repository.serverExists(serverId)))
      throw new NotFoundError('server not found');
    if (!(await this.permissionChecker.canRevokeInvite(userId, serverId))) {
      throw new ForbiddenError('user cannot revoke invitations for this server');
    }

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
}
