import type { Role } from '../../../generated/prisma/client.js';

export interface RoleResponseDto {
  id: string;
  serverId: string;
  name: string;
  position: number;
  permissions: string[];
  createdAt: string;
  updatedAt: string;
}

export const toRoleResponse = (role: Role): RoleResponseDto => ({
  id: role.id,
  serverId: role.serverId,
  name: role.name,
  position: role.position,
  permissions: role.permissions,
  createdAt: role.createdAt.toISOString(),
  updatedAt: role.updatedAt.toISOString(),
});
