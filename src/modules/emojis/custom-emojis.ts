/**
 * Capacidad base de emojis personalizados por servidor (estáticos y animados
 * juntos), la del nivel 0 de boost. Los niveles la amplían: ver EMOJI_CAPACITY_BY_LEVEL.
 */
export const MAX_EMOJIS_PER_SERVER = 50;

/** Mismo tope que media aplica al purpose `emoji` (RNF: 5 MB). */
export const MAX_EMOJI_BYTES = 5 * 1024 * 1024;

/** Formatos de imagen aceptados (los mismos que media para el purpose `emoji`). */
export const EMOJI_CONTENT_TYPES: readonly string[] = Object.freeze([
  'image/png',
  'image/webp',
  'image/gif',
]);

/**
 * Nombre con el que se escribe el emoji (`:nombre:`): de 2 a 32 letras sin
 * tildes, números o guiones bajos, como en Discord. Así el token del mensaje
 * (`<:nombre:id>`) no necesita escaparse.
 */
const EMOJI_NAME_RE = /^[A-Za-z0-9_]{2,32}$/;

export const isValidEmojiName = (value: unknown): value is string =>
  typeof value === 'string' && EMOJI_NAME_RE.test(value);

/**
 * Clave que genera media para el purpose `emoji`: `emoji/<uuid>.<png|webp|gif>`.
 * Cualquier otra (un avatar, un adjunto, `../`) se rechaza antes de tocar media.
 */
const EMOJI_OBJECT_KEY_RE =
  /^emoji\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|webp|gif)$/;

export const isEmojiObjectKey = (value: unknown): value is string =>
  typeof value === 'string' && EMOJI_OBJECT_KEY_RE.test(value);

/** Un GIF se muestra animado; PNG y WebP, estáticos. */
export const isAnimatedEmojiType = (contentType: string): boolean => contentType === 'image/gif';
