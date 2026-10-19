export const PERMISSION_ADMINISTRATOR = 'ADMINISTRATOR';
export const PERMISSION_VIEW_CHANNEL = 'VIEW_CHANNEL';
export const PERMISSION_SEND_MESSAGES = 'SEND_MESSAGES';
export const PERMISSION_CONNECT_VOICE = 'CONNECT_VOICE';
export const PERMISSION_MENTION_ROLES = 'MENTION_ROLES';
export const PERMISSION_MENTION_EVERYONE = 'MENTION_EVERYONE';

export const VALID_PERMISSIONS = Object.freeze([
  PERMISSION_ADMINISTRATOR,
  PERMISSION_VIEW_CHANNEL,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_CONNECT_VOICE,
  PERMISSION_MENTION_ROLES,
  PERMISSION_MENTION_EVERYONE,
] as const);

export type Permission = (typeof VALID_PERMISSIONS)[number];

export const ALL_PERMISSIONS: readonly Permission[] = Object.freeze([...VALID_PERMISSIONS].sort());

// `MENTION_EVERYONE` no viene por defecto: mencionar a todo el servidor es una
// capacidad sensible que el owner/ADMINISTRATOR concede desde los defaults o
// asignándola a un rol.
export const DEFAULT_MEMBER_PERMISSIONS: readonly Permission[] = Object.freeze([
  PERMISSION_VIEW_CHANNEL,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_CONNECT_VOICE,
  PERMISSION_MENTION_ROLES,
]);

export const isPermission = (value: unknown): value is Permission =>
  typeof value === 'string' && VALID_PERMISSIONS.some((permission) => permission === value);
