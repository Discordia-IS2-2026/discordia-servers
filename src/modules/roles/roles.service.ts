import { ConflictError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { CreateRoleInput } from './dtos/create-role.dto.js';
import { toRoleResponse, type RoleResponseDto } from './dtos/role-response.dto.js';
import type { RolesRepository } from './roles.repository.js';

// Initial permissions on newly created roles; this does not define a server default role.
export const DEFAULT_ROLE_PERMISSIONS: readonly string[] = Object.freeze([]);

export class RolesService {
  constructor(private readonly repository: RolesRepository) {}

  create(serverId: string, userId: string, input: CreateRoleInput): Promise<RoleResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      // Of course, replace this owner check when server administrative permissions are implemented.
      // rn only owner can create roles
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can create roles');
      const position = ((await repository.maxPosition(serverId)) ?? -1) + 1;
      if (position > 2147483647) throw new ConflictError('role positions are exhausted');
      return toRoleResponse(
        await repository.create(serverId, input.name, position, DEFAULT_ROLE_PERMISSIONS),
      );
    });
  }
}
