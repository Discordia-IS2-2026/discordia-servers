import { BadRequestError } from '../../../http/errors.js';
import { SERVER_NAME_MAX_LENGTH } from '../servers.constants.js';

/** Shared by create and update: trimmed, between 1 and SERVER_NAME_MAX_LENGTH characters. */
export const parseServerName = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > SERVER_NAME_MAX_LENGTH) {
    throw new BadRequestError(
      `name must contain between 1 and ${SERVER_NAME_MAX_LENGTH} characters`,
    );
  }
  return value.trim();
};

/**
 * True when `value` is an object URL under our media storage. Both sides go
 * through the WHATWG parser, so dot segments (`/../`, `%2e%2e`) and look-alike
 * prefixes (`…/discordia-media-evil/…`) cannot escape the base.
 */
export const isMediaStorageUrl = (value: string, mediaPublicBaseUrl: string): boolean => {
  const href = URL.parse(value)?.href;
  return (
    href !== undefined &&
    href.startsWith(`${mediaPublicBaseUrl}/`) &&
    href.length > mediaPublicBaseUrl.length + 1
  );
};

/** Purpose de media que corresponde a cada imagen del servidor. */
export const SERVER_IMAGE_PURPOSE = {
  iconUrl: 'server_icon',
  bannerUrl: 'server_banner',
} as const;

/**
 * Key que arma media para una imagen del servidor (`build_object_key` en
 * discordia-media: `<purpose>/<uuid4>.<subtipo>`). Media solo firma JPEG, PNG o WebP
 * de hasta 5 MB para estos purposes, así que la key también garantiza el tipo y el
 * tamaño: un PDF o un MP4 subido como `attachment` (o el banner como ícono) no pasa.
 */
const serverImageKeyPattern = (purpose: string): RegExp =>
  new RegExp(
    `^${purpose}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(jpeg|png|webp)$`,
  );
const SERVER_IMAGE_KEY = {
  iconUrl: serverImageKeyPattern(SERVER_IMAGE_PURPOSE.iconUrl),
  bannerUrl: serverImageKeyPattern(SERVER_IMAGE_PURPOSE.bannerUrl),
};

/**
 * Server images (icon, banner) are references already uploaded through the
 * media service with their own purpose: a URL under `mediaPublicBaseUrl` whose key
 * is `server_icon/…` (iconUrl) or `server_banner/…` (bannerUrl), or null to remove
 * the image.
 */
export const parseServerImageUrl = (
  value: unknown,
  field: 'iconUrl' | 'bannerUrl',
  mediaPublicBaseUrl: string,
): string | null => {
  if (value === null) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestError(`${field} must be a non-empty string or null`);
  }
  const url = value.trim();
  if (!isMediaStorageUrl(url, mediaPublicBaseUrl)) {
    throw new BadRequestError(
      `${field} must be a URL from the Discordia media service (${mediaPublicBaseUrl}/...)`,
    );
  }
  // Ya normalizada y bajo la base (isMediaStorageUrl): lo que sigue es la key.
  const key = new URL(url).href.slice(mediaPublicBaseUrl.length + 1);
  if (!SERVER_IMAGE_KEY[field].test(key)) {
    const purpose = SERVER_IMAGE_PURPOSE[field];
    throw new BadRequestError(
      `${field} tiene que ser una imagen subida a media con el propósito "${purpose}" ` +
        `(JPEG, PNG o WebP de hasta 5 MB): ${mediaPublicBaseUrl}/${purpose}/<id>.<jpeg|png|webp>`,
    );
  }
  return url;
};
