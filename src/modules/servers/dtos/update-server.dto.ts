import { BadRequestError } from '../../../http/errors.js';
import { parseServerImageUrl, parseServerName } from './server-fields.js';

export const UPDATABLE_SERVER_FIELDS = ['name', 'iconUrl', 'bannerUrl'] as const;
export type UpdatableServerField = (typeof UPDATABLE_SERVER_FIELDS)[number];

/** Partial update: an absent field is left untouched; null removes an image. */
export interface UpdateServerDto {
  name?: string;
  iconUrl?: string | null;
  bannerUrl?: string | null;
}

export const parseUpdateServer = (body: unknown, mediaPublicBaseUrl: string): UpdateServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  const keys = Object.keys(data);
  if (!keys.length || keys.some((key) => !UPDATABLE_SERVER_FIELDS.some((field) => field === key))) {
    throw new BadRequestError('body must contain name, iconUrl or bannerUrl and no unknown fields');
  }
  const input: UpdateServerDto = {};
  if ('name' in data) input.name = parseServerName(data.name);
  if ('iconUrl' in data)
    input.iconUrl = parseServerImageUrl(data.iconUrl, 'iconUrl', mediaPublicBaseUrl);
  if ('bannerUrl' in data)
    input.bannerUrl = parseServerImageUrl(data.bannerUrl, 'bannerUrl', mediaPublicBaseUrl);
  return input;
};
