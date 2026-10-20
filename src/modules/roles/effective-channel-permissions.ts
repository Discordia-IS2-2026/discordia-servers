import { ALL_PERMISSIONS, PERMISSION_ADMINISTRATOR } from './permissions.js';

export const effectiveChannelPermissions = ({
  isOwner,
  basePermissions,
  channelRolePermissions,
}: {
  isOwner: boolean;
  basePermissions: readonly string[];
  channelRolePermissions: readonly { allow: readonly string[]; deny: readonly string[] }[];
}): string[] => {
  // Only base permissions can grant the administrator bypass.
  if (isOwner || basePermissions.includes(PERMISSION_ADMINISTRATOR)) return [...ALL_PERMISSIONS];
  const permissions = new Set(basePermissions);
  for (const override of channelRolePermissions) {
    for (const denied of override.deny) permissions.delete(denied);
  }
  // Apply every allow after every deny: results do not depend on role order.
  for (const override of channelRolePermissions) {
    for (const allowed of override.allow) permissions.add(allowed);
  }
  return [...permissions].sort();
};
