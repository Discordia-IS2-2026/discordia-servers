import { BadRequestError } from '../../../http/errors.js';
import { isPermission, type Permission } from '../../roles/permissions.js';

export interface ChannelRolePermissionsInput {
  allow: Permission[];
  deny: Permission[];
}

export interface ChannelRolePermissionsResponseDto {
  channelId: string;
  roleId: string;
  allow: string[];
  deny: string[];
}

export interface ChannelPermissionsResponseDto {
  channelId: string;
  channelType: 'TEXT' | 'VOICE' | 'THREAD';
  version: number;
  availablePermissions: readonly Permission[];
  data: (ChannelRolePermissionsResponseDto & {
    name: string;
    position: number;
    configured: boolean;
  })[];
}

export const parseChannelRolePermissions = (body: unknown): ChannelRolePermissionsInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestError('body must be a JSON object');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'allow' && key !== 'deny'))
    throw new BadRequestError('body contains unknown fields');
  if (!Array.isArray(data.allow) || !Array.isArray(data.deny))
    throw new BadRequestError('allow and deny must be arrays');
  if (!data.allow.every(isPermission) || !data.deny.every(isPermission))
    throw new BadRequestError('allow or deny contains an unknown permission');
  const allow = [...new Set(data.allow)].sort();
  const deny = [...new Set(data.deny)].sort();
  if (allow.some((permission) => deny.includes(permission)))
    throw new BadRequestError('a permission cannot be both allowed and denied');
  return { allow, deny };
};
