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

/**
 * Server images (icon, banner) are references already uploaded through the
 * media service: a URL under `mediaPublicBaseUrl`, or null to remove the image.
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
  return url;
};
