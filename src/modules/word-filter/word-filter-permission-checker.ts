import { PERMISSION_ADMINISTRATOR } from '../roles/permissions.js';
import { unionRolePermissions } from '../roles/role-permissions.js';

/**
 * Permisos de rol que habilitan administrar las palabras prohibidas. Hoy solo
 * ADMINISTRATOR; para sumar un permiso de moderación alcanza con agregarlo al
 * catálogo de roles y a esta lista.
 */
export const WORD_FILTER_MANAGE_PERMISSIONS: readonly string[] = Object.freeze([
  PERMISSION_ADMINISTRATOR,
]);

/** Roles de un miembro dentro del servidor; null si no tiene Membership. */
export type WordFilterMemberRoles = { permissions: string[] }[] | null;

export interface WordFilterPermissionChecker {
  canManage(isOwner: boolean, roles: WordFilterMemberRoles): boolean;
}

/** Modera el owner (aun sin Membership) y quien tenga un rol con alguno de esos permisos. */
export class RoleWordFilterPermissionChecker implements WordFilterPermissionChecker {
  constructor(private readonly permissions: readonly string[] = WORD_FILTER_MANAGE_PERMISSIONS) {}

  canManage(isOwner: boolean, roles: WordFilterMemberRoles): boolean {
    if (isOwner) return true;
    return (
      roles !== null &&
      unionRolePermissions(roles).some((permission) => this.permissions.includes(permission))
    );
  }
}
