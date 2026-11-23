import { PERMISSION_ADMINISTRATOR, PERMISSION_MANAGE_EMOJIS } from '../roles/permissions.js';
import { unionRolePermissions } from '../roles/role-permissions.js';

/**
 * Permisos de rol que habilitan cargar y eliminar emojis personalizados:
 * `MANAGE_EMOJIS` y, como siempre, `ADMINISTRATOR` (que incluye todo).
 */
export const EMOJI_MANAGE_PERMISSIONS: readonly string[] = Object.freeze([
  PERMISSION_ADMINISTRATOR,
  PERMISSION_MANAGE_EMOJIS,
]);

/** Roles de un miembro dentro del servidor; null si no tiene Membership. */
export type EmojiMemberRoles = { permissions: string[] }[] | null;

export interface EmojiPermissionChecker {
  canManage(isOwner: boolean, roles: EmojiMemberRoles): boolean;
}

/** El owner (aun sin Membership) y quien tenga un rol con alguno de esos permisos. */
export class RoleEmojiPermissionChecker implements EmojiPermissionChecker {
  constructor(private readonly permissions: readonly string[] = EMOJI_MANAGE_PERMISSIONS) {}

  canManage(isOwner: boolean, roles: EmojiMemberRoles): boolean {
    if (isOwner) return true;
    return (
      roles !== null &&
      unionRolePermissions(roles).some((permission) => this.permissions.includes(permission))
    );
  }
}
