import { ALL_PERMISSIONS, PERMISSION_ADMINISTRATOR } from './permissions.js';
import { unionRolePermissions } from './role-permissions.js';

/** Callers must obtain these roles from the actor's real, server-scoped Membership. */
export const hasAdministratorRole = (
  roles: readonly { permissions: readonly string[] }[],
): boolean => unionRolePermissions(roles).includes(PERMISSION_ADMINISTRATOR);

/**
 * Permisos base de un miembro del servidor: los que el servidor concede a todos
 * (`serverDefaults`, ver `Server.defaultPermissions`) más los de sus roles.
 *
 * The caller reads current membership/roles. No membership means no roles here.
 * Server-wide base before channel overrides; consumers must also check channelType.
 */
export const effectivePermissions = ({
  isOwner,
  roles,
  serverDefaults = [],
}: {
  isOwner: boolean;
  roles: readonly { permissions: readonly string[] }[];
  /** `Server.defaultPermissions`: permisos de todo miembro, haya o no rol. */
  serverDefaults?: readonly string[];
}): string[] => {
  if (isOwner) return [...ALL_PERMISSIONS];
  const permissions = unionRolePermissions(roles);
  if (hasAdministratorRole(roles)) return [...ALL_PERMISSIONS];
  // Defense in depth for historical/malformed defaults: they never grant admin.
  return [
    ...new Set([
      ...serverDefaults.filter((permission) => permission !== PERMISSION_ADMINISTRATOR),
      ...permissions,
    ]),
  ].sort();
};
