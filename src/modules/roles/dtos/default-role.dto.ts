import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface SetDefaultRoleInput {
  roleId: string | null;
}

export interface DefaultRoleResponseDto {
  serverId: string;
  defaultRoleId: string | null;
}

export const parseDefaultRole = (body: unknown): SetDefaultRoleInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestError('body must be a JSON object');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'roleId'))
    throw new BadRequestError('body contains unknown fields');
  if (data.roleId !== null && !isUuid(data.roleId))
    throw new BadRequestError('roleId must be a UUID or null');
  return { roleId: data.roleId as string | null };
};
