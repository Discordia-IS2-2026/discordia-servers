import {
  PERMISSION_MENTION_EVERYONE,
  PERMISSION_MENTION_ROLES,
  PERMISSION_PIN_MESSAGES,
  PERMISSION_SEND_MESSAGES,
} from '../roles/permissions.js';

/** Duraciones permitidas en segundos: 60 s, 5 min, 10 min, 1 h, 1 día y 1 semana. */
export const MEMBER_TIMEOUT_DURATIONS_SECONDS = Object.freeze([
  60, 300, 600, 3600, 86400, 604800,
] as const);

export const MAX_MEMBER_TIMEOUT_REASON_LENGTH = 512;

/**
 * Permisos que pierde un miembro aislado, en todos los canales del servidor.
 *
 * - `SEND_MESSAGES`: messaging ya lo exige para enviar (y lo va a exigir para
 *   editar y reaccionar: el catálogo no tiene un permiso propio de reacciones).
 * - `MENTION_ROLES` / `MENTION_EVERYONE`: solo sirven al enviar; se quitan para
 *   que la respuesta no sugiera capacidades que no puede usar.
 * - `PIN_MESSAGES`: fijar o desfijar cambia el canal para todos, igual que escribir.
 *
 * `MANAGE_MESSAGES` se conserva a propósito: el aislamiento limita escribir y hablar,
 * no moderar. Un moderador aislado puede seguir eliminando mensajes.
 *
 * Voz: el catálogo no tiene un permiso de "hablar" (solo `CONNECT_VOICE`, que se
 * conserva: puede entrar como oyente). Voice decide si deja publicar audio con
 * `timedOutUntil` de check-membership. `VIEW_CHANNEL` también se conserva.
 */
export const MEMBER_TIMEOUT_REVOKED_PERMISSIONS: readonly string[] = Object.freeze([
  PERMISSION_SEND_MESSAGES,
  PERMISSION_MENTION_ROLES,
  PERMISSION_MENTION_EVERYONE,
  PERMISSION_PIN_MESSAGES,
]);

export const isMemberTimeoutDuration = (value: unknown): value is number =>
  typeof value === 'number' &&
  MEMBER_TIMEOUT_DURATIONS_SECONDS.some((duration) => duration === value);

/**
 * Hasta cuándo sigue aislado, o null si no tiene fila o ya venció. Una fila
 * vencida equivale a "no aislado": la expiración (CA2) sale de esta comparación,
 * sin jobs que limpien la tabla.
 */
export const activeTimeoutUntil = (
  timeout: { until: Date } | null | undefined,
  now: Date,
): Date | null => (timeout && timeout.until.getTime() > now.getTime() ? timeout.until : null);

/**
 * Quita los permisos de un aislamiento vigente. Se aplica después de resolver
 * owner/ADMINISTRATOR y overrides de canal: ADMINISTRATOR recibe todo el catálogo,
 * pero no pasa nada porque a un ADMINISTRATOR no se lo puede aislar. Si recibió
 * el rol después de que lo aislaran, el aislamiento sigue aplicando hasta que
 * venza o lo levanten (el owner o un administrador de jerarquía superior).
 * El owner nunca se pasa por acá: quien llama lo excluye.
 */
export const withoutTimedOutPermissions = (
  permissions: readonly string[],
  timedOutUntil: Date | null,
): string[] =>
  timedOutUntil
    ? permissions.filter((permission) => !MEMBER_TIMEOUT_REVOKED_PERMISSIONS.includes(permission))
    : [...permissions];
