import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { CreateRoleInput } from './dtos/create-role.dto.js';
import type { DefaultPermissionsResponseDto } from './dtos/default-permissions.dto.js';
import { validateDefaultPermissions } from './dtos/default-permissions.dto.js';
import { toRoleResponse, type RoleResponseDto } from './dtos/role-response.dto.js';
import type { RolesRepository, RolesTransactionRepository } from './roles.repository.js';
import type { UpdateRolePermissionsInput } from './dtos/update-role-permissions.dto.js';
import {
  ALL_PERMISSIONS,
  PERMISSION_ADMINISTRATOR,
  PERMISSION_MANAGE_ROLES,
} from './permissions.js';
import { effectivePermissions, hasAdministratorRole } from './effective-permissions.js';
import {
  highestRolePosition,
  canAssignRole,
  assignmentUnavailableReason,
  canReorderRoles,
  canManageRolePermissions,
  hasRoleManagementPermission,
  canEditRolePermissions,
  canCreateRole,
  requiredRolePermissions,
  reorderableRolePositions,
} from './role-hierarchy.js';
import type { ReorderRolesInput } from './dtos/reorder-roles.dto.js';
import type { RoleManagementContextResponseDto } from './dtos/role-management-context-response.dto.js';
import type { MemberRolesResponseDto } from './dtos/member-roles-response.dto.js';
import type { ListRoleMembersResponseDto } from './dtos/list-role-members.dto.js';
import type { DefaultRoleResponseDto, SetDefaultRoleInput } from './dtos/default-role.dto.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import { MAX_PERMISSIONS_VERSION } from '../channels/dtos/batch-channel-permissions.dto.js';
import {
  encodeMembershipCursor,
  toMemberResponse,
  type ListMembersInput,
} from '../memberships/dtos/list-members.dto.js';

// Initial permissions on newly created roles; this does not define a server default role.
export const DEFAULT_ROLE_PERMISSIONS: readonly string[] = Object.freeze([]);

export class RolesService {
  constructor(private readonly repository: RolesRepository) {}

  delete(serverId: string, roleId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      const { server, authority } = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'delete roles',
      );
      assertServerNotSuspended(server);
      const role = await repository.findRole(roleId);
      if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
      if (!canEditRolePermissions(authority, role))
        throw new ForbiddenError('cannot delete a protected role or one outside your authority');
      if (server.defaultRoleId === roleId)
        throw new ConflictError(
          'select another default role or clear it before deleting this role',
          'DEFAULT_ROLE_CANNOT_BE_DELETED',
        );

      const channels = await repository.findChannelsWithRoleOverrides(serverId, roleId);
      if (channels.some((channel) => channel.permissionsVersion >= MAX_PERMISSIONS_VERSION))
        throw new ConflictError(
          'channel permissions version is exhausted',
          'CHANNEL_PERMISSIONS_VERSION_EXHAUSTED',
        );
      // Like batch writers, update channel versions before modifying overrides.
      // Serializable retries repeat authorization and all reads; failed attempts roll back.
      if (channels.length > 0)
        await repository.advanceChannelPermissionsVersions(
          serverId,
          channels.map((channel) => channel.id),
        );
      if ((await repository.deleteRole(serverId, roleId)).count !== 1)
        throw new NotFoundError('role not found');
      await repository.closePositionGap(serverId, role.position);
    });
  }

  setDefaultRole(
    serverId: string,
    userId: string,
    input: SetDefaultRoleInput,
  ): Promise<DefaultRoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can configure the default role');
      assertServerNotSuspended(server);
      if (input.roleId !== null) {
        const role = await repository.findRole(input.roleId);
        if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
      }
      const updated = await repository.updateDefaultRole(serverId, input.roleId);
      return { serverId: updated.id, defaultRoleId: updated.defaultRoleId };
    });
  }

  listMembers(
    serverId: string,
    roleId: string,
    userId: string,
    input: ListMembersInput,
  ): Promise<ListRoleMembersResponseDto> {
    return this.repository.transaction(async (repository) => {
      // Lectura para cualquier miembro (como en Discord, la lista de miembros se
      // agrupa por rol para todos); modificar roles sigue exigiendo autoridad.
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const isMember =
        server.ownerId === userId || (await repository.findMemberRoles(serverId, userId)) !== null;
      if (!isMember) throw new ForbiddenError('only server members can view role members');
      const role = await repository.findRole(roleId);
      if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
      // Auditing does not require authority to mutate the requested role.
      const { rows, total } = await repository.listRoleMembers(serverId, roleId, input);
      const page = rows.slice(0, input.limit);
      return {
        data: page.map(toMemberResponse),
        nextCursor:
          rows.length > input.limit ? encodeMembershipCursor(page[page.length - 1]!) : null,
        total,
      };
    });
  }

  /** Roles del servidor, del de mayor jerarquía al de menor. Solo miembros. */
  list(serverId: string, userId: string): Promise<{ data: RoleResponseDto[] }> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const isMember =
        server.ownerId === userId || (await repository.findMemberRoles(serverId, userId)) !== null;
      if (!isMember) throw new ForbiddenError('only server members can view roles');

      const roles = await repository.listRoles(serverId);
      return { data: roles.map(toRoleResponse) };
    });
  }

  /** Permisos que todo miembro del servidor tiene sin rol. Cualquier miembro. */
  getDefaultPermissions(serverId: string, userId: string): Promise<DefaultPermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const membership =
        server.ownerId === userId ? null : await repository.findMemberRoles(serverId, userId);
      if (server.ownerId !== userId && membership === null) {
        throw new ForbiddenError('only server members can view the default permissions');
      }
      const actorRoles = membership?.roles.map(({ role }) => role) ?? [];
      const isAdministrator = membership !== null && hasAdministratorRole(actorRoles);
      return {
        serverId,
        permissions: server.defaultPermissions,
        canManage: server.ownerId === userId || isAdministrator,
        actorPermissions: effectivePermissions({
          isOwner: server.ownerId === userId,
          roles: actorRoles,
          serverDefaults: server.defaultPermissions,
        }),
      };
    });
  }

  /**
   * Reemplaza los permisos por defecto del servidor (owner o ADMINISTRATOR).
   * `[]` es válido y deja a los miembros sin rol sin ningún permiso.
   */
  updateDefaultPermissions(
    serverId: string,
    userId: string,
    input: UpdateRolePermissionsInput,
  ): Promise<DefaultPermissionsResponseDto> {
    validateDefaultPermissions(input.permissions);
    return this.repository.transaction(async (repository) => {
      await this.requireAdministration(
        repository,
        serverId,
        userId,
        'edit the default permissions',
        false,
      );
      const updated = await repository.updateDefaultPermissions(serverId, input.permissions);
      return {
        serverId,
        permissions: updated.defaultPermissions,
        canManage: true,
        // Quien llega acá es owner o ADMINISTRATOR: tiene todo el catálogo.
        actorPermissions: [...ALL_PERMISSIONS],
      };
    });
  }

  /**
   * Derives authority from one transaction snapshot; does not authorize access.
   * Callers require membership/ownership for reads or the appropriate authority
   * for mutations. Defaults and channel overrides never grant role management.
   */
  private async readActorContext(
    repository: RolesTransactionRepository,
    serverId: string,
    userId: string,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');

    // Los roles del actor se leen siempre (incluso para el owner): la regla de
    // "no quitarse ADMINISTRATOR del rol propio" de updatePermissions depende de ellos.
    const membership = await repository.findMemberRoles(serverId, userId);
    const actorRoles = membership?.roles.map(({ role }) => role) ?? [];
    return {
      server,
      roles: actorRoles,
      authority: {
        isOwner: server.ownerId === userId,
        isAdministrator: membership !== null && hasAdministratorRole(actorRoles),
        canManageRoles: membership !== null && hasRoleManagementPermission(actorRoles),
        grantablePermissions: effectivePermissions({
          isOwner: server.ownerId === userId,
          roles: actorRoles,
          serverDefaults: membership ? server.defaultPermissions : [],
        }),
        membershipId: membership?.id ?? null,
        userId,
        highestPosition: highestRolePosition(actorRoles),
      },
    };
  }

  private async requireAdministration(
    repository: RolesTransactionRepository,
    serverId: string,
    userId: string,
    action: string,
    roleManagement = true,
  ) {
    const context = await this.readActorContext(repository, serverId, userId);
    if (
      !context.authority.isOwner &&
      !(roleManagement ? context.authority.canManageRoles : context.authority.isAdministrator)
    ) {
      throw new ForbiddenError(
        roleManagement
          ? `only the server owner, an administrator or a role manager can ${action}`
          : `only the server owner or an administrator can ${action}`,
      );
    }
    return context;
  }

  managementContext(serverId: string, userId: string): Promise<RoleManagementContextResponseDto> {
    return this.repository.transaction(async (repository) => {
      const {
        server,
        roles: actorRoles,
        authority,
      } = await this.readActorContext(repository, serverId, userId);
      if (!authority.isOwner && authority.membershipId === null)
        throw new ForbiddenError('only server members can view role management context');
      const roles = await repository.listRoles(serverId);
      const assignedIds = new Set(actorRoles.map((role) => role.id));
      const grantable =
        authority.isOwner || authority.canManageRoles ? [...authority.grantablePermissions] : [];
      const positions = reorderableRolePositions(authority, roles);
      const movable = new Set(positions);
      const maxPosition = highestRolePosition(roles);
      return {
        serverId,
        defaultRoleId: server.defaultRoleId ?? null,
        actor: {
          isOwner: authority.isOwner,
          hasAdministratorRole: authority.isAdministrator,
          hasManageRolesPermission: actorRoles.some((role) =>
            role.permissions.includes(PERMISSION_MANAGE_ROLES),
          ),
          highestRolePosition: authority.highestPosition,
          canCreateRoles: canCreateRole(authority, maxPosition),
          grantablePermissions: grantable,
          reorderablePositions: positions,
        },
        roles: roles.map((role) => {
          const canEditPermissions = canEditRolePermissions(authority, role);
          const canAssign =
            canAssignRole(authority, role) && canManageRolePermissions(authority, role.permissions);
          return {
            ...toRoleResponse(role),
            assignedToActor: assignedIds.has(role.id),
            capabilities: {
              canEditPermissions,
              selectablePermissions: canEditPermissions ? [...grantable] : [],
              requiredPermissions: requiredRolePermissions(authority, role, assignedIds),
              canAssignToEligibleMembers: canAssign,
              canRemoveFromEligibleMembers: canAssign,
              canReorder: movable.has(role.position),
            },
          };
        }),
      };
    });
  }

  memberRoles(
    serverId: string,
    membershipId: string,
    userId: string,
  ): Promise<MemberRolesResponseDto> {
    return this.repository.transaction(async (repository) => {
      const { server, authority } = await this.readActorContext(repository, serverId, userId);
      if (!authority.isOwner && authority.membershipId === null)
        throw new ForbiddenError('only server members can view member roles');
      const target = await repository.findMembership(membershipId, serverId);
      if (!target || target.serverId !== serverId) throw new NotFoundError('membership not found');
      const assignedIds = new Set(target.roles.map(({ role }) => role.id));
      const roles = await repository.listRoles(serverId);
      return {
        serverId,
        membershipId,
        roles: roles.map((role) => {
          const assigned = assignedIds.has(role.id);
          const unavailable = assignmentUnavailableReason(authority, target, role, server.ownerId);
          const assignUnavailableReason =
            unavailable ?? (assigned ? 'ROLE_ALREADY_ASSIGNED' : null);
          const removeUnavailableReason = unavailable ?? (assigned ? null : 'ROLE_NOT_ASSIGNED');
          return {
            roleId: role.id,
            name: role.name,
            position: role.position,
            assigned,
            canAssign: assignUnavailableReason === null,
            canRemove: removeUnavailableReason === null,
            assignUnavailableReason,
            removeUnavailableReason,
          };
        }),
      };
    });
  }

  reorder(
    serverId: string,
    userId: string,
    input: ReorderRolesInput,
  ): Promise<{ data: RoleResponseDto[] }> {
    return this.repository.transaction(async (repository) => {
      const { authority } = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'reorder roles',
      );
      const roles = await repository.listRoles(serverId);
      const ids = new Set(input.roleIds);
      if (
        input.roleIds.length !== roles.length ||
        ids.size !== roles.length ||
        roles.some((role) => !ids.has(role.id))
      )
        throw new BadRequestError('roleIds must contain every role of this server exactly once');
      if (!canReorderRoles(authority, roles, input.roleIds))
        throw new ForbiddenError(
          'administrators may only reorder roles strictly below their highest role',
        );
      await repository.reorder(serverId, input.roleIds);
      return { data: (await repository.listRoles(serverId)).map(toRoleResponse) };
    });
  }

  updatePermissions(
    serverId: string,
    roleId: string,
    userId: string,
    input: UpdateRolePermissionsInput,
  ): Promise<RoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      const { roles: actorRoles, authority } = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'edit role permissions',
      );
      const role = await repository.findRole(roleId);
      if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
      const required = requiredRolePermissions(
        authority,
        role,
        new Set(actorRoles.map((assignedRole) => assignedRole.id)),
      );
      if (
        required.includes(PERMISSION_ADMINISTRATOR) &&
        !input.permissions.includes(PERMISSION_ADMINISTRATOR)
      ) {
        throw new ForbiddenError('cannot remove ADMINISTRATOR from your own assigned role');
      }
      if (
        required.includes(PERMISSION_MANAGE_ROLES) &&
        !input.permissions.includes(PERMISSION_MANAGE_ROLES)
      ) {
        throw new ForbiddenError('cannot remove MANAGE_ROLES from your own assigned role');
      }
      if (
        !canEditRolePermissions(authority, role) ||
        !canManageRolePermissions(authority, input.permissions)
      )
        throw new ForbiddenError(
          'cannot edit a protected role or grant permissions outside your authority',
        );
      return toRoleResponse(await repository.updatePermissions(roleId, input.permissions));
    });
  }

  private async validateAssignment(
    repository: RolesTransactionRepository,
    serverId: string,
    membershipId: string,
    roleId: string,
  ) {
    const membership = await repository.findMembership(membershipId, serverId);
    if (!membership || membership.serverId !== serverId)
      throw new NotFoundError('membership not found');
    const role = await repository.findRole(roleId);
    if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
    return { membership, role };
  }

  assign(serverId: string, membershipId: string, roleId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      const { authority, server } = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'assign roles',
      );
      const { membership, role } = await this.validateAssignment(
        repository,
        serverId,
        membershipId,
        roleId,
      );
      if (assignmentUnavailableReason(authority, membership, role, server.ownerId) !== null)
        throw new ForbiddenError(
          'cannot assign roles above your hierarchy, manage superior members or the owner, or manage your own assignments',
        );
      await repository.assign(membershipId, roleId);
    });
  }

  remove(serverId: string, membershipId: string, roleId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      const { authority, server } = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'remove roles',
      );
      const { membership, role } = await this.validateAssignment(
        repository,
        serverId,
        membershipId,
        roleId,
      );
      if (assignmentUnavailableReason(authority, membership, role, server.ownerId) !== null)
        throw new ForbiddenError(
          'cannot remove roles above your hierarchy, manage superior members or the owner, or manage your own assignments',
        );
      await repository.removeAssignment(membershipId, roleId);
    });
  }

  create(serverId: string, userId: string, input: CreateRoleInput): Promise<RoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      const { authority } = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'create roles',
      );
      const maxPosition = await repository.maxPosition(serverId);
      const next = (maxPosition ?? -1) + 1;
      if (!canCreateRole(authority, maxPosition))
        throw new ConflictError('role positions are exhausted');
      // Like deletion compaction, insertion may renumber protected slots without changing relative order.
      const position = authority.isOwner ? next : authority.highestPosition!;
      if (!authority.isOwner) await repository.shiftForInsertion(serverId, position);
      return toRoleResponse(
        await repository.create(serverId, input.name, position, DEFAULT_ROLE_PERMISSIONS),
      );
    });
  }
}
