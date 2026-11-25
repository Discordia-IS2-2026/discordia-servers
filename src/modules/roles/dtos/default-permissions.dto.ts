import { BadRequestError } from '../../../http/errors.js';
import { isDefaultPermission } from '../permissions.js';
import { parseUpdateRolePermissions } from './update-role-permissions.dto.js';

export const validateDefaultPermissions = (permissions: readonly string[]): void => {
  if (!permissions.every(isDefaultPermission))
    throw new BadRequestError(
      'default permissions must be known permissions other than ADMINISTRATOR, MANAGE_ROLES, MANAGE_MESSAGES or MANAGE_EMOJIS',
    );
};

export const parseDefaultPermissions = (body: unknown) => {
  const input = parseUpdateRolePermissions(body);
  validateDefaultPermissions(input.permissions);
  return input;
};

/**
 * `Server.defaultPermissions`: los permisos que **todo miembro** del servidor
 * tiene sin necesidad de rol (el equivalente al rol `@everyone` de Discord).
 *
 * Solo lo edita el owner o un miembro real con `ADMINISTRATOR` por rol asignado
 * (`PUT /servers/{serverId}/permissions`); cualquier miembro puede consultarlo
 * (`GET`). Quitar `MENTION_ROLES` de acá revoca la mención a roles a quien no la
 * tenga además por un rol (CA2).
 */
export interface DefaultPermissionsResponseDto {
  serverId: string;
  permissions: string[];
  /**
   * `true` si el actor puede editar los defaults (owner o `ADMINISTRATOR` en sus
   * roles asignados). La UI lo usa para habilitar el toggle; el `PUT` lo vuelve a
   * validar server-side.
   */
  canManage: boolean;
  /**
   * Permisos efectivos del actor en el servidor: `defaultPermissions` + los de
   * sus roles (todo el catálogo para owner/`ADMINISTRATOR`). La UI lo usa para
   * ofrecer `@everyone` en el autocompletado solo si el permiso está vigente.
   */
  actorPermissions: string[];
}
