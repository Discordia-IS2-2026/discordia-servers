import { randomUUID } from 'node:crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { BanPermissionChecker } from '../bans/ban-permission-checker.js';
import { RoleBanPermissionChecker } from '../bans/role-ban-permission-checker.js';
import { BAN_TARGET_ROLE_TOO_HIGH_DETAIL } from '../bans/bans.service.js';
import type { MembershipRevokedEvent } from '../outbox/domain-event.js';
import { ownershipTransferCancelledEvents } from '../ownership/ownership-events.js';
import { effectivePermissions } from '../roles/effective-permissions.js';
import { PERMISSION_MENTION_EVERYONE, PERMISSION_MENTION_ROLES } from '../roles/permissions.js';
import type { LeaveServerResponseDto } from './dtos/leave-server-response.dto.js';
import {
  encodeMembershipCursor,
  toMemberResponse,
  type ListMembersInput,
  type ListMembersResponseDto,
} from './dtos/list-members.dto.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import { MAX_RESOLVED_MENTION_USERS } from './dtos/resolve-mentions.dto.js';
import type {
  ResolveMentionsInput,
  ResolveMentionsResponseDto,
} from './dtos/resolve-mentions.dto.js';
import type { MembershipsRepository } from './memberships.repository.js';

export class MembershipsService {
  constructor(
    private readonly repository: MembershipsRepository,
    // Kick shares the existing moderation policy, never the ban persistence.
    private readonly moderation: BanPermissionChecker = new RoleBanPermissionChecker(),
    /** Reloj para decidir si un aislamiento sigue vigente; inyectable en tests. */
    private readonly now: () => Date = () => new Date(),
  ) {}

  kick(serverId: string, actorId: string, membershipId: string): Promise<void> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (!(await this.moderation.canListBans(actorId, server, repository)))
        throw new ForbiddenError('missing permission to kick members of this server');
      assertServerNotSuspended(server);
      const target = await repository.findMembershipById(serverId, membershipId);
      if (!target) throw new NotFoundError('membership not found');
      if (target.userId === actorId) throw new BadRequestError('users cannot kick themselves');
      if (target.userId === server.ownerId)
        throw new ConflictError('the server owner cannot be kicked', 'OWNER_CANNOT_BE_KICKED');
      const decision = await this.moderation.canBan(actorId, target.userId, server, repository);
      if (!decision.allowed)
        throw new ForbiddenError(
          decision.reason === 'INSUFFICIENT_ROLE_HIERARCHY'
            ? BAN_TARGET_ROLE_TOO_HIGH_DETAIL
            : 'missing permission to kick members of this server',
        );
      if (
        (await repository.deleteMembership(target.id, { serverId, userId: target.userId, actorId }))
          .count === 0
      )
        throw new NotFoundError('membership not found');
      const revokedAt = new Date();
      const cancelled = await repository.cancelPendingRecipientTransfer(
        serverId,
        target.userId,
        revokedAt,
      );
      const event: MembershipRevokedEvent = {
        eventId: randomUUID(),
        type: 'membership.revoked',
        occurredAt: revokedAt,
        payload: {
          membershipId: target.id,
          serverId,
          userId: target.userId,
          revokedAt: revokedAt.toISOString(),
          reason: 'KICKED',
        },
      };
      await outbox.append([
        event,
        ...ownershipTransferCancelledEvents(cancelled, 'RECIPIENT_KICKED'),
      ]);
    });
  }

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
    // El owner nunca figura aislado (no se lo puede aislar; ver timeouts).
    const timeouts =
      page.length > 0
        ? await this.repository.listActiveTimeouts(
            serverId,
            page.map((row) => row.userId).filter((userId) => userId !== server.ownerId),
            this.now(),
          )
        : [];
    const timedOutUntil = new Map(timeouts.map(({ userId, until }) => [userId, until]));

    return {
      data: page.map((row) => ({
        ...toMemberResponse(row),
        timedOutUntil: timedOutUntil.get(row.userId)?.toISOString() ?? null,
      })),
      nextCursor: hasMore && last ? encodeMembershipCursor(last) : null,
    };
  }

  /**
   * Resuelve las menciones de un mensaje contra el servidor:
   *
   * - `userIds` (`<@userId>`, CA1): intersección con los miembros reales. El owner
   *   también califica porque tiene su propia Membership.
   * - `roleIds` (`<@&roleId>`, CA2): se aceptan solo si el actor (`x-user-id`,
   *   el autor del mensaje) tiene `MENTION_ROLES` — permiso que todo miembro
   *   tiene por defecto y el moderador puede quitar — y si el rol pertenece al
   *   servidor. Los roles aceptados se expanden a sus miembros.
   * - `everyone` (`@everyone`, CA3): se acepta solo si el actor tiene
   *   `MENTION_EVERYONE` (opt-in: owner/ADMINISTRATOR o un rol que lo conceda) y
   *   se expande a todos los miembros del servidor.
   *
   * Fail-soft: sin identidad, sin permiso, con un rol ajeno o con un autor que
   * no es miembro, las menciones especiales simplemente no se expanden (nunca
   * 403): Messaging persiste el mensaje igual y el token queda como texto plano.
   */
  async resolveMentions(
    serverId: string,
    authorId: string | undefined,
    input: ResolveMentionsInput,
  ): Promise<ResolveMentionsResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');

    // Los permisos del actor solo hacen falta para roles o @everyone. Las
    // menciones directas de usuario no dependen de permisos.
    const permissions =
      input.roleIds.length > 0 || input.everyone
        ? await this.actorPermissions(server, authorId)
        : [];

    const roleIds = await this.grantedRoleIds(server.id, permissions, input.roleIds);
    const everyone = input.everyone && permissions.includes(PERMISSION_MENTION_EVERYONE);

    const requestedUsers =
      input.userIds.length > 0 ? await this.repository.listMemberIds(serverId, input.userIds) : [];
    const members = new Set(requestedUsers.map((row) => row.userId));

    const resolved = new Set<string>();
    // Orden determinista: primero los usuarios pedidos (en el orden pedido),
    // después los miembros de los roles aceptados y por último todo el servidor
    // para @everyone, sin repetidos.
    for (const userId of input.userIds) {
      if (members.has(userId)) resolved.add(userId);
    }
    if (roleIds.length > 0) {
      const roleMembers = await this.repository.listUserIdsByRoleIds(serverId, roleIds);
      for (const userId of roleMembers.map((row) => row.userId).sort()) {
        resolved.add(userId);
      }
    }
    if (everyone) {
      const allMembers = await this.repository.listAllMemberIds(serverId);
      for (const userId of allMembers.map((row) => row.userId)) {
        resolved.add(userId);
      }
    }

    return {
      userIds: [...resolved].slice(0, MAX_RESOLVED_MENTION_USERS),
      roleIds,
      everyone,
    };
  }

  /**
   * Permisos base del actor. `[]` si no hay identidad o si el actor no es
   * miembro (los defaults son para miembros). El owner recibe el catálogo
   * completo. El resultado es `defaultPermissions ∪ permisos de sus roles`.
   */
  private async actorPermissions(
    server: { id: string; ownerId: string; defaultPermissions: string[] },
    authorId: string | undefined,
  ): Promise<string[]> {
    if (!authorId) return [];

    const isOwner = server.ownerId === authorId;
    const membership = isOwner
      ? null
      : await this.repository.findMembershipWithRoles(server.id, authorId);
    // Sin Membership (el actor no es miembro del servidor) no hay permisos
    // por defecto que aplicar: los defaults son para miembros.
    if (!isOwner && !membership) return [];

    return effectivePermissions({
      isOwner,
      roles: membership?.roles.map(({ role }) => role) ?? [],
      serverDefaults: server.defaultPermissions,
    });
  }

  /** Roles mencionados que el actor puede mencionar y que existen en el servidor. */
  private async grantedRoleIds(
    serverId: string,
    permissions: readonly string[],
    roleIds: string[],
  ): Promise<string[]> {
    if (roleIds.length === 0 || !permissions.includes(PERMISSION_MENTION_ROLES)) return [];

    const existing = await this.repository.listRoleIds(serverId, roleIds);
    const accepted = new Set(existing.map((role) => role.id));
    return roleIds.filter((roleId) => accepted.has(roleId));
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
      const cancelled = await repository.cancelPendingRecipientTransfer(
        serverId,
        userId,
        revokedAt,
      );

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
      await outbox.append([
        event,
        ...ownershipTransferCancelledEvents(cancelled, 'RECIPIENT_LEFT'),
      ]);

      return { serverId, leftNow: true };
    });
  }
}
