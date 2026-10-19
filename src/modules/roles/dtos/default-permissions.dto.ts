/**
 * `Server.defaultPermissions`: los permisos que **todo miembro** del servidor
 * tiene sin necesidad de rol (el equivalente al rol `@everyone` de Discord).
 *
 * Solo lo edita el owner o un miembro con `ADMINISTRATOR` en sus permisos base
 * (`PUT /servers/{serverId}/permissions`); cualquier miembro puede consultarlo
 * (`GET`). Quitar `MENTION_ROLES` de acá revoca la mención a roles a quien no la
 * tenga además por un rol (CA2).
 */
export interface DefaultPermissionsResponseDto {
  serverId: string;
  permissions: string[];
  /**
   * `true` si el actor puede editar los defaults (owner o `ADMINISTRATOR` en sus
   * permisos base). La UI lo usa para habilitar el toggle; el `PUT` lo vuelve a
   * validar server-side.
   */
  canManage: boolean;
}
