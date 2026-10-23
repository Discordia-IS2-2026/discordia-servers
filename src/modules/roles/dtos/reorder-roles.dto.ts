import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface ReorderRolesInput {
  roleIds: string[];
}

export const parseReorderRoles = (body: unknown): ReorderRolesInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestError('body must be a JSON object');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'roleIds'))
    throw new BadRequestError('body contains unknown fields');
  if (!Array.isArray(data.roleIds) || !data.roleIds.every(isUuid))
    throw new BadRequestError('roleIds must be an array of UUIDs');
  const roleIds = data.roleIds.map((id) => id.toLowerCase());
  if (new Set(roleIds).size !== roleIds.length)
    throw new BadRequestError('roleIds must not contain duplicates');
  return { roleIds };
};
