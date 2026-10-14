import { ALL_PERMISSIONS, PERMISSION_ADMINISTRATOR } from './permissions.js';
import { unionRolePermissions } from './role-permissions.js';

// The caller reads current membership/roles. No membership means no roles here.
// These are server-wide permissions; consumers must also check channelType.
export const effectivePermissions = ({
  isOwner,
  roles,
}: {
  isOwner: boolean;
  roles: readonly { permissions: readonly string[] }[];
}): string[] => {
  if (isOwner) return [...ALL_PERMISSIONS];
  const permissions = unionRolePermissions(roles);
  return permissions.includes(PERMISSION_ADMINISTRATOR) ? [...ALL_PERMISSIONS] : permissions;
};
