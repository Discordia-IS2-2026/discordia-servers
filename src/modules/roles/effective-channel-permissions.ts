import { ALL_PERMISSIONS, PERMISSION_ADMINISTRATOR } from './permissions.js';

export const effectiveChannelPermissions = ({
  isOwner,
  basePermissions,
  channelRolePermissions,
}: {
  isOwner: boolean;
  basePermissions: readonly string[];
  channelRolePermissions: readonly {
    roleId: string;
    position: number;
    allow: readonly string[];
    deny: readonly string[];
  }[];
}): string[] => {
  // Only base permissions can grant the administrator bypass.
  if (isOwner || basePermissions.includes(PERMISSION_ADMINISTRATOR)) return [...ALL_PERMISSIONS];
  const permissions = new Set(basePermissions);
  const resolved = new Set<string>();
  // Sort a copy: first explicit rule wins; absence is INHERIT, not DENY.
  // Positions are unique in PostgreSQL; ID is a deterministic defensive tie-break.
  const ordered = [...channelRolePermissions].sort(
    (a, b) => b.position - a.position || (a.roleId < b.roleId ? -1 : a.roleId > b.roleId ? 1 : 0),
  );
  for (const override of ordered) {
    for (const denied of override.deny) {
      if (!resolved.has(denied)) {
        permissions.delete(denied);
        resolved.add(denied);
      }
    }
    for (const allowed of override.allow) {
      if (!resolved.has(allowed)) {
        permissions.add(allowed);
        resolved.add(allowed);
      }
    }
  }
  return [...permissions].sort();
};
