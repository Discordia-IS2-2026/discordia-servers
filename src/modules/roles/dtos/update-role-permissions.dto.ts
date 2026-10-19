import { BadRequestError } from '../../../http/errors.js';
import { isPermission, type Permission } from '../permissions.js';

export interface UpdateRolePermissionsInput {
  permissions: Permission[];
}

export const parseUpdateRolePermissions = (body: unknown): UpdateRolePermissionsInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'permissions')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (!Array.isArray(data.permissions)) {
    throw new BadRequestError('permissions must be an array');
  }
  if (!data.permissions.every(isPermission)) {
    throw new BadRequestError('permissions contains an unknown permission');
  }
  return { permissions: [...new Set(data.permissions)].sort() };
};
