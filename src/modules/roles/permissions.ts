export const PERMISSION_ADMINISTRATOR = 'ADMINISTRATOR';
export const PERMISSION_MANAGE_ROLES = 'MANAGE_ROLES';
export const PERMISSION_CREATE_INVITES = 'CREATE_INVITES';
export const PERMISSION_VIEW_CHANNEL = 'VIEW_CHANNEL';
export const PERMISSION_SEND_MESSAGES = 'SEND_MESSAGES';
export const PERMISSION_CONNECT_VOICE = 'CONNECT_VOICE';
export const PERMISSION_MENTION_ROLES = 'MENTION_ROLES';
export const PERMISSION_MENTION_EVERYONE = 'MENTION_EVERYONE';
export const PERMISSION_PIN_MESSAGES = 'PIN_MESSAGES';
/** Eliminar mensajes de cualquier miembro (messaging). No permite editarlos. */
export const PERMISSION_MANAGE_MESSAGES = 'MANAGE_MESSAGES';
export const PERMISSION_MANAGE_EMOJIS = 'MANAGE_EMOJIS';

export const VALID_PERMISSIONS = Object.freeze([
  PERMISSION_ADMINISTRATOR,
  PERMISSION_MANAGE_ROLES,
  PERMISSION_CREATE_INVITES,
  PERMISSION_VIEW_CHANNEL,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_CONNECT_VOICE,
  PERMISSION_MENTION_ROLES,
  PERMISSION_MENTION_EVERYONE,
  PERMISSION_PIN_MESSAGES,
  PERMISSION_MANAGE_MESSAGES,
  PERMISSION_MANAGE_EMOJIS,
] as const);

export type Permission = (typeof VALID_PERMISSIONS)[number];

export const ALL_PERMISSIONS: readonly Permission[] = Object.freeze([...VALID_PERMISSIONS].sort());

// `MENTION_EVERYONE` no viene por defecto: mencionar a todo el servidor es una
// capacidad sensible que el owner/ADMINISTRATOR concede desde los defaults o
// asignándola a un rol. `PIN_MESSAGES` (fijar y desfijar mensajes, como en
// Discord) tampoco: es una capacidad de moderación.
export const DEFAULT_MEMBER_PERMISSIONS: readonly Permission[] = Object.freeze([
  PERMISSION_VIEW_CHANNEL,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_CONNECT_VOICE,
  PERMISSION_MENTION_ROLES,
]);

export const isPermission = (value: unknown): value is Permission =>
  typeof value === 'string' && VALID_PERMISSIONS.some((permission) => permission === value);

// Permisos administrativos: solo se conceden con un rol, nunca a todo miembro.
// `MANAGE_EMOJIS` (cargar y eliminar emojis personalizados) y `MANAGE_MESSAGES`
// (eliminar mensajes ajenos) entran en este grupo.
const ROLE_ONLY_PERMISSIONS: readonly string[] = Object.freeze([
  PERMISSION_ADMINISTRATOR,
  PERMISSION_MANAGE_ROLES,
  PERMISSION_MANAGE_MESSAGES,
  PERMISSION_MANAGE_EMOJIS,
]);

export const VALID_DEFAULT_PERMISSIONS = Object.freeze(
  VALID_PERMISSIONS.filter((permission) => !ROLE_ONLY_PERMISSIONS.includes(permission)),
);

export const isDefaultPermission = (
  value: unknown,
): value is (typeof VALID_DEFAULT_PERMISSIONS)[number] =>
  isPermission(value) && !ROLE_ONLY_PERMISSIONS.includes(value);

const CHANNEL_PERMISSIONS = Object.freeze({
  TEXT: Object.freeze([
    PERMISSION_VIEW_CHANNEL,
    PERMISSION_SEND_MESSAGES,
    PERMISSION_MENTION_ROLES,
    PERMISSION_MENTION_EVERYONE,
    PERMISSION_PIN_MESSAGES,
    PERMISSION_MANAGE_MESSAGES,
  ] as const),
  // Los canales de voz también tienen chat de texto (como en Discord): se puede
  // restringir quién escribe o menciona ahí. Fijar y gestionar mensajes son de
  // TEXT: en voz vale lo que dé el rol, sin override por canal.
  VOICE: Object.freeze([
    PERMISSION_VIEW_CHANNEL,
    PERMISSION_CONNECT_VOICE,
    PERMISSION_SEND_MESSAGES,
    PERMISSION_MENTION_ROLES,
    PERMISSION_MENTION_EVERYONE,
  ] as const),
});

export type ChannelPermissionType = 'TEXT' | 'VOICE' | 'THREAD';

/** Los hilos se comportan como canales de texto para sus permisos. */
const permissionType = (type: ChannelPermissionType): 'TEXT' | 'VOICE' =>
  type === 'VOICE' ? 'VOICE' : 'TEXT';

export const permissionsForChannelType = (type: ChannelPermissionType): readonly Permission[] =>
  CHANNEL_PERMISSIONS[permissionType(type)];

export const areChannelPermissionsCompatible = (
  type: ChannelPermissionType,
  permissions: readonly string[],
): boolean =>
  permissions.every((permission) =>
    permissionsForChannelType(type).some((applicable) => applicable === permission),
  );
