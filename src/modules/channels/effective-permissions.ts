/**
 * Permisos temporales que devuelve check-membership para un canal.
 *
 * Hoy solo recibe un booleano: true si el usuario es dueño o miembro del servidor.
 * No consulta sus roles ni los permisos guardados en Role.permissions.
 *
 * Ejemplo: X es miembro y su rol tiene permissions: []. Aun así, esta función
 * devuelve VIEW_CHANNEL, SEND_MESSAGES y CONNECT_VOICE por ser miembro. Para alguien ajeno,
 * devuelve []. Tampoco distingue entre canales de texto y de voz.
 *
 * Los roles ya existen, pero falta conectar sus permisos con este cálculo.
 * Editar un rol todavía no cambia esta respuesta. ADMINISTRATOR se usa para
 * autorizar la edición de permisos de roles, no se agrega aquí automáticamente.
 * Voice debe comprobar también que el canal sea VOICE antes de permitir entrar, por ejemplo.
 */
import {
  PERMISSION_VIEW_CHANNEL,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_CONNECT_VOICE,
} from '../roles/permissions.js';

export {
  PERMISSION_VIEW_CHANNEL,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_CONNECT_VOICE,
} from '../roles/permissions.js';

export const effectivePermissions = (canView: boolean): string[] =>
  canView ? [PERMISSION_VIEW_CHANNEL, PERMISSION_SEND_MESSAGES, PERMISSION_CONNECT_VOICE] : [];
