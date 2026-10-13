/**
 * Permisos efectivos de un usuario sobre un canal (contrato check-membership v2).
 *
 * Versión PROVISORIA: quien puede ver el canal (dueño o
 * miembro) recibe el conjunto básico, y quien no puede ver el canal no recibe ninguno.
 *
 * Cuando existan roles, solo hay que reemplazar el cuerpo de esta función (y, para el baneo o
 * la suspensión, devolver `[]`): el contrato HTTP, el DTO y los tests de contrato no cambian.
 *
 * Los nombres de permiso son los que consumen otros servicios:
 *  - CONNECT_VOICE: lo exige `discordia-voice` para unirse a un canal de voz
 *    (configurable allá con VOICE_CONNECT_PERMISSION).
 */
export const PERMISSION_VIEW_CHANNEL = 'VIEW_CHANNEL';
export const PERMISSION_SEND_MESSAGES = 'SEND_MESSAGES';
export const PERMISSION_CONNECT_VOICE = 'CONNECT_VOICE';

export const effectivePermissions = (canView: boolean): string[] =>
  canView ? [PERMISSION_VIEW_CHANNEL, PERMISSION_SEND_MESSAGES, PERMISSION_CONNECT_VOICE] : [];
