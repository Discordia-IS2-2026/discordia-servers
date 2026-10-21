import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import {
  parseChannelRolePermissions,
  type ChannelRolePermissionsInput,
} from './channel-role-permissions.dto.js';

// In addition to the shared 16 KiB HTTP limit; bound transaction work explicitly.
export const MAX_CHANNEL_PERMISSION_CHANGES = 50;
export const MAX_PERMISSIONS_VERSION = 2147483647;

export type ChannelPermissionChange =
  { roleId: string; reset: true } | ({ roleId: string } & ChannelRolePermissionsInput);

export interface BatchChannelPermissionsInput {
  expectedVersion: number;
  changes: ChannelPermissionChange[];
}

export const parseBatchChannelPermissions = (body: unknown): BatchChannelPermissionsInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestError('body must be a JSON object');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'expectedVersion' && key !== 'changes'))
    throw new BadRequestError('body contains unknown fields');
  if (
    typeof data.expectedVersion !== 'number' ||
    !Number.isInteger(data.expectedVersion) ||
    data.expectedVersion < 0 ||
    data.expectedVersion > MAX_PERMISSIONS_VERSION
  )
    throw new BadRequestError('expectedVersion must be a nonnegative PostgreSQL integer');
  if (
    !Array.isArray(data.changes) ||
    data.changes.length === 0 ||
    data.changes.length > MAX_CHANNEL_PERMISSION_CHANGES
  )
    throw new BadRequestError(
      `changes must contain between 1 and ${MAX_CHANNEL_PERMISSION_CHANGES} items`,
    );
  const seen = new Set<string>();
  const changes = data.changes.map((value: unknown): ChannelPermissionChange => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new BadRequestError('each change must be a JSON object');
    const { roleId, ...operation } = value as Record<string, unknown>;
    if (!isUuid(roleId)) throw new BadRequestError('roleId must be a UUID');
    if (seen.has(roleId.toLowerCase()))
      throw new BadRequestError('changes contains duplicate roles');
    seen.add(roleId.toLowerCase());
    if ('reset' in operation) {
      if (operation.reset !== true || Object.keys(operation).length !== 1)
        throw new BadRequestError('reset must be true and cannot be combined with other fields');
      return { roleId, reset: true };
    }
    return { roleId, ...parseChannelRolePermissions(operation) };
  });
  return { expectedVersion: data.expectedVersion, changes };
};
