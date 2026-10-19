import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { MembershipRevokedEvent } from '../outbox/domain-event.js';
import { effectivePermissions } from '../roles/effective-permissions.js';
import { PERMISSION_MENTION_ROLES } from '../roles/permissions.js';
import type { LeaveServerResponseDto } from './dtos/leave-server-response.dto.js';
import {
  encodeMembershipCursor,
  toMemberResponse,
  type ListMembersInput,
  type ListMembersResponseDto,
} from './dtos/list-members.dto.js';
import { MAX_RESOLVED_MENTION_USERS } from './dtos/resolve-mentions.dto.js';
import type {
  ResolveMentionsInput,
  ResolveMentionsResponseDto,
} from './dtos/resolve-mentions.dto.js';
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
   * Resuelve las menciones de un mensaje contra el servidor:
   *
   * - `userIds` (`<@userId>`, CA1): intersección con los miembros reales. El owner
   *   también califica porque tiene su propia Membership.
   * - `roleIds` (`<@&roleId>`, CA2): se aceptan solo si el actor (`x-user-id`,
   *   el autor del mensaje) tiene `MENTION_ROLES` — permiso que todo miembro
   *   tiene por defecto y el moderador puede quitar — y si el rol pertenece al
   *   servidor. Los roles aceptados se expanden a sus miembros.
   *
   * Fail-soft: sin identidad, sin permiso, con un rol ajeno o con un autor que
   * no es miembro, los roles simplemente no se expanden (nunca 403): Messaging
   * persiste el mensaje igual y el token queda como texto plano.
   */
  async resolveMentions(
    serverId: string,
    authorId: string | undefined,
    input: ResolveMentionsInput,
  ): Promise<ResolveMentionsResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');

    const roleIds = await this.grantedRoleIds(server, authorId, input.roleIds);

    const requestedUsers =
      input.userIds.length > 0 ? await this.repository.listMemberIds(serverId, input.userIds) : [];
    const members = new Set(requestedUsers.map((row) => row.userId));

    const resolved = new Set<string>();
    // Orden determinista: primero los usuarios pedidos (en el orden pedido) y
    // después los miembros de los roles aceptados, sin repetidos.
    for (const userId of input.userIds) {
      if (members.has(userId)) resolved.add(userId);
    }
    if (roleIds.length > 0) {
      const roleMembers = await this.repository.listUserIdsByRoleIds(serverId, roleIds);
      for (const userId of roleMembers.map((row) => row.userId).sort()) {
        resolved.add(userId);
      }
    }

    return {
      userIds: [...resolved].slice(0, MAX_RESOLVED_MENTION_USERS),
      roleIds,
    };
  }

  /** Roles mencionados que el actor puede mencionar y que existen en el servidor. */
  private async grantedRoleIds(
    server: { id: string; ownerId: string; defaultPermissions: string[] },
    authorId: string | undefined,
    roleIds: string[],
  ): Promise<string[]> {
    if (roleIds.length === 0 || !authorId) return [];

    const isOwner = server.ownerId === authorId;
    const membership = isOwner
      ? null
      : await this.repository.findMembershipWithRoles(server.id, authorId);
    // Sin Membership (el actor no es miembro del servidor) no hay permisos
    // por defecto que aplicar: los defaults son para miembros.
    if (!isOwner && !membership) return [];

    const permissions = effectivePermissions({
      isOwner,
      roles: membership?.roles.map(({ role }) => role) ?? [],
      serverDefaults: server.defaultPermissions,
    });
    if (!permissions.includes(PERMISSION_MENTION_ROLES)) return [];

    const existing = await this.repository.listRoleIds(server.id, roleIds);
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
