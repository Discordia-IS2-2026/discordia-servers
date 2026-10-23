import { PERMISSION_ADMINISTRATOR, PERMISSION_MANAGE_ROLES } from './permissions.js';

export const hasRoleManagementPermission = (
  roles: readonly { permissions: readonly string[] }[],
): boolean =>
  roles.some(
    (role) =>
      role.permissions.includes(PERMISSION_ADMINISTRATOR) ||
      role.permissions.includes(PERMISSION_MANAGE_ROLES),
  );

/** Authority is built from the current server and actual Membership inside a transaction. */
export interface RoleAuthority {
  isOwner: boolean;
  isAdministrator: boolean;
  canManageRoles: boolean;
  grantablePermissions: readonly string[];
  userId: string;
  membershipId: string | null;
  highestPosition: number | null;
}

export const highestRolePosition = (roles: readonly { position: number }[]): number | null =>
  roles.reduce<number | null>(
    (highest, role) => (highest === null ? role.position : Math.max(highest, role.position)),
    null,
  );

const hasAdministrativeLevel = (actor: RoleAuthority): boolean =>
  (actor.isAdministrator || actor.canManageRoles === true) &&
  actor.membershipId !== null &&
  actor.highestPosition !== null;

/** Managers cannot manipulate existing privileged roles, even to remove their privileges. */
export const canManageRolePermissions = (
  actor: RoleAuthority,
  permissions: readonly string[],
): boolean =>
  actor.isOwner ||
  actor.isAdministrator ||
  (hasAdministrativeLevel(actor) &&
    permissions.every((permission) => actor.grantablePermissions.includes(permission)));

export const canEditRole = (actor: RoleAuthority, role: { position: number }): boolean =>
  actor.isOwner || (hasAdministrativeLevel(actor) && role.position < actor.highestPosition!);

export const canAssignRole = canEditRole;

export const canEditRolePermissions = (
  actor: RoleAuthority,
  role: { position: number; permissions: readonly string[] },
): boolean => canEditRole(actor, role) && canManageRolePermissions(actor, role.permissions);

export const canCreateRole = (actor: RoleAuthority, maxPosition: number | null): boolean =>
  (actor.isOwner || hasAdministrativeLevel(actor)) && (maxPosition ?? -1) < 2147483647;

/** Assigned-role safeguards also apply to the owner for ADMINISTRATOR. */
export const requiredRolePermissions = (
  actor: RoleAuthority,
  role: { id: string; permissions: readonly string[] },
  assignedRoleIds: ReadonlySet<string>,
): string[] => {
  if (!assignedRoleIds.has(role.id)) return [];
  return [...new Set(role.permissions)]
    .filter(
      (permission) =>
        permission === PERMISSION_ADMINISTRATOR ||
        (!actor.isOwner && permission === PERMISSION_MANAGE_ROLES),
    )
    .sort();
};

/** These slots can be permuted; every other role must keep its absolute position. */
export const reorderableRolePositions = (
  actor: RoleAuthority,
  roles: readonly { position: number; permissions: readonly string[] }[],
): number[] => {
  const positions = roles
    .filter((role) => canEditRolePermissions(actor, role))
    .map((role) => role.position)
    .sort((a, b) => b - a);
  return positions.length > 1 ? positions : [];
};

export const canManageMemberAssignments = (
  actor: RoleAuthority,
  target: { id: string; userId: string; roles: readonly { role: { position: number } }[] },
  ownerId: string,
): boolean =>
  actor.isOwner ||
  (hasAdministrativeLevel(actor) &&
    target.id !== actor.membershipId &&
    target.userId !== actor.userId &&
    target.userId !== ownerId &&
    (highestRolePosition(target.roles.map(({ role }) => role)) ?? -1) <= actor.highestPosition!);

export type AssignmentUnavailableReason =
  | 'MISSING_MANAGE_ROLES_PERMISSION'
  | 'TARGET_PROTECTED'
  | 'INSUFFICIENT_ROLE_HIERARCHY'
  | 'ROLE_PERMISSIONS_OUT_OF_SCOPE';

/** Shared by mutation authorization and recipient-specific read capabilities. */
export const assignmentUnavailableReason = (
  actor: RoleAuthority,
  target: Parameters<typeof canManageMemberAssignments>[1],
  role: { position: number; permissions: readonly string[] },
  ownerId: string,
): AssignmentUnavailableReason | null => {
  if (actor.isOwner) return null;
  if (!hasAdministrativeLevel(actor)) return 'MISSING_MANAGE_ROLES_PERMISSION';
  if (!canManageMemberAssignments(actor, target, ownerId)) return 'TARGET_PROTECTED';
  if (!canAssignRole(actor, role)) return 'INSUFFICIENT_ROLE_HIERARCHY';
  if (!canManageRolePermissions(actor, role.permissions)) return 'ROLE_PERMISSIONS_OUT_OF_SCOPE';
  return null;
};

/** The complete-set validation is done by the service before evaluating protected positions. */
export const canReorderRoles = (
  actor: RoleAuthority,
  roles: readonly { id: string; position: number; permissions: readonly string[] }[],
  roleIds: readonly string[],
): boolean => {
  if (actor.isOwner) return true;
  if (!hasAdministrativeLevel(actor)) return false;
  const positions = new Map(roleIds.map((id, index) => [id, roleIds.length - 1 - index]));
  return roles.every((role) => {
    const next = positions.get(role.id);
    return (
      next === role.position ||
      (next !== undefined && next < actor.highestPosition! && canEditRolePermissions(actor, role))
    );
  });
};
