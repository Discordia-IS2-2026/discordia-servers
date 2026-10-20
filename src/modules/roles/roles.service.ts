import { ConflictError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { CreateRoleInput } from './dtos/create-role.dto.js';
import type { DefaultPermissionsResponseDto } from './dtos/default-permissions.dto.js';
import { validateDefaultPermissions } from './dtos/default-permissions.dto.js';
import { toRoleResponse, type RoleResponseDto } from './dtos/role-response.dto.js';
import type { RolesRepository, RolesTransactionRepository } from './roles.repository.js';
import type { UpdateRolePermissionsInput } from './dtos/update-role-permissions.dto.js';
import { ALL_PERMISSIONS, PERMISSION_ADMINISTRATOR } from './permissions.js';
import { effectivePermissions, hasAdministratorRole } from './effective-permissions.js';

// Initial permissions on newly created roles; this does not define a server default role.
export const DEFAULT_ROLE_PERMISSIONS: readonly string[] = Object.freeze([]);

export class RolesService {
  constructor(private readonly repository: RolesRepository) {}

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
   * Autoriza al owner o a un miembro real con ADMINISTRATOR por rol asignado y
   * devuelve los roles del actor, incluido el owner. `action` completa el mensaje
   * de error (p. ej. "edit role permissions").
   */
  private async requireAdministration(
    repository: RolesTransactionRepository,
    serverId: string,
    userId: string,
    action: string,
  ): Promise<readonly { id: string; permissions: string[] }[]> {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');

    // Los roles del actor se leen siempre (incluso para el owner): la regla de
    // "no quitarse ADMINISTRATOR del rol propio" de updatePermissions depende de ellos.
    const membership = await repository.findMemberRoles(serverId, userId);
    const actorRoles = membership?.roles.map(({ role }) => role) ?? [];
    if (server.ownerId !== userId && (!membership || !hasAdministratorRole(actorRoles))) {
      throw new ForbiddenError(`only the server owner or an administrator can ${action}`);
    }
    return actorRoles;
  }

  updatePermissions(
    serverId: string,
    roleId: string,
    userId: string,
    input: UpdateRolePermissionsInput,
  ): Promise<RoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      const actorRoles = await this.requireAdministration(
        repository,
        serverId,
        userId,
        'edit role permissions',
      );
      const role = await repository.findRole(roleId);
      if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
      if (
        actorRoles.some((assignedRole) => assignedRole.id === roleId) &&
        role.permissions.includes(PERMISSION_ADMINISTRATOR) &&
        !input.permissions.includes(PERMISSION_ADMINISTRATOR)
      ) {
        throw new ForbiddenError('cannot remove ADMINISTRATOR from your own assigned role');
      }
      return toRoleResponse(await repository.updatePermissions(roleId, input.permissions));
    });
  }

  private async requireOwner(
    repository: RolesTransactionRepository,
    serverId: string,
    userId: string,
    action: string,
  ): Promise<void> {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    // Replace here when administrative permissions based on roles are implemented.
    if (server.ownerId !== userId) throw new ForbiddenError(`only the server owner can ${action}`);
  }

  private async validateAssignment(
    repository: RolesTransactionRepository,
    serverId: string,
    membershipId: string,
    roleId: string,
  ): Promise<void> {
    const membership = await repository.findMembership(membershipId);
    if (!membership || membership.serverId !== serverId)
      throw new NotFoundError('membership not found');
    const role = await repository.findRole(roleId);
    if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
  }

  assign(serverId: string, membershipId: string, roleId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      await this.requireOwner(repository, serverId, userId, 'assign roles');
      await this.validateAssignment(repository, serverId, membershipId, roleId);
      await repository.assign(membershipId, roleId);
    });
  }

  remove(serverId: string, membershipId: string, roleId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      await this.requireOwner(repository, serverId, userId, 'remove roles');
      await this.validateAssignment(repository, serverId, membershipId, roleId);
      await repository.removeAssignment(membershipId, roleId);
    });
  }

  create(serverId: string, userId: string, input: CreateRoleInput): Promise<RoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      await this.requireOwner(repository, serverId, userId, 'create roles');
      const position = ((await repository.maxPosition(serverId)) ?? -1) + 1;
      if (position > 2147483647) throw new ConflictError('role positions are exhausted');
      return toRoleResponse(
        await repository.create(serverId, input.name, position, DEFAULT_ROLE_PERMISSIONS),
      );
    });
  }
}
