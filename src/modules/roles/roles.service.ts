import { ConflictError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { CreateRoleInput } from './dtos/create-role.dto.js';
import { toRoleResponse, type RoleResponseDto } from './dtos/role-response.dto.js';
import type { RolesRepository, RolesTransactionRepository } from './roles.repository.js';
import type { UpdateRolePermissionsInput } from './dtos/update-role-permissions.dto.js';
import { PERMISSION_ADMINISTRATOR } from './permissions.js';
import { unionRolePermissions } from './role-permissions.js';

// Initial permissions on newly created roles; this does not define a server default role.
export const DEFAULT_ROLE_PERMISSIONS: readonly string[] = Object.freeze([]);

export class RolesService {
  constructor(private readonly repository: RolesRepository) {}

  updatePermissions(
    serverId: string,
    roleId: string,
    userId: string,
    input: UpdateRolePermissionsInput,
  ): Promise<RoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const membership = await repository.findMemberRoles(serverId, userId);
      const actorRoles = membership?.roles.map(({ role }) => role) ?? [];
      if (
        server.ownerId !== userId &&
        !unionRolePermissions(actorRoles).includes(PERMISSION_ADMINISTRATOR)
      ) {
        throw new ForbiddenError(
          'only the server owner or an administrator can edit role permissions',
        );
      }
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
